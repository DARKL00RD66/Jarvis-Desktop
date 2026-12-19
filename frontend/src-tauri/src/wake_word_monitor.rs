//! Cancellable, local-only microphone capture for the Jarvis wake-word model.
//!
//! The detector receives 16 kHz mono PCM in 10 ms blocks. A bounded queue
//! separates CPAL's realtime callback from inference. No audio is written to
//! disk or sent over the network by this module.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, SampleFormat, Stream, StreamConfig};
use micro_wakeword::{AUDIO_BLOCK_SAMPLES, Detector, SAMPLE_RATE};
use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Fft, FixedSync, Resampler};

const AUDIO_QUEUE_CAPACITY: usize = 32;
const AUDIO_WAIT: Duration = Duration::from_millis(50);

#[derive(Debug, Clone)]
pub enum WakeWordEvent {
    Detected { probability: f32 },
    Failed(String),
}

pub struct WakeWordMonitor {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl WakeWordMonitor {
    /// Starts the model and microphone stream, returning only after the stream
    /// is live. If device access or model loading fails, the error is returned
    /// synchronously so the settings UI can show it.
    pub fn start<F>(config_path: impl Into<PathBuf>, handler: F) -> Result<Self, String>
    where
        F: Fn(WakeWordEvent) + Send + 'static,
    {
        let stop = Arc::new(AtomicBool::new(false));
        let thread_stop = stop.clone();
        let (ready_sender, ready_receiver) = mpsc::sync_channel(1);
        let path = config_path.into();

        let thread = thread::Builder::new()
            .name("jarvis-wake-word".into())
            .spawn(move || {
                run_monitor(path, thread_stop, ready_sender, handler);
            })
            .map_err(|error| format!("Could not start the wake-word worker: {error}"))?;

        match ready_receiver.recv_timeout(Duration::from_secs(20)) {
            Ok(Ok(())) => Ok(Self {
                stop,
                thread: Some(thread),
            }),
            Ok(Err(error)) => {
                stop.store(true, Ordering::Release);
                let _ = thread.join();
                Err(error)
            }
            Err(error) => {
                stop.store(true, Ordering::Release);
                let _ = thread.join();
                Err(format!("Wake-word startup did not finish: {error}"))
            }
        }
    }

    pub fn is_finished(&self) -> bool {
        self.thread.as_ref().is_none_or(JoinHandle::is_finished)
    }

    /// Requests cancellation. The worker checks the flag at least every
    /// 50 ms, drops the CPAL stream, and releases the microphone before join.
    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for WakeWordMonitor {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Default)]
struct AudioStatus {
    dropped_blocks: AtomicUsize,
    error: Mutex<Option<String>>,
}

impl AudioStatus {
    fn take_dropped(&self) -> usize {
        self.dropped_blocks.swap(0, Ordering::Relaxed)
    }

    fn report_error(&self, error: String) {
        let mut pending = self.error.lock().unwrap_or_else(|lock| lock.into_inner());
        if pending.is_none() {
            *pending = Some(error);
        }
    }

    fn take_error(&self) -> Option<String> {
        self.error
            .lock()
            .unwrap_or_else(|lock| lock.into_inner())
            .take()
    }
}

fn run_monitor<F>(
    config_path: PathBuf,
    stop: Arc<AtomicBool>,
    ready: mpsc::SyncSender<Result<(), String>>,
    handler: F,
) where
    F: Fn(WakeWordEvent),
{
    let mut detector = match Detector::from_config(&config_path) {
        Ok(detector) => detector,
        Err(error) => {
            let message = format!("Could not load the Hey Jarvis wake-word model: {error}");
            let _ = ready.send(Err(message));
            return;
        }
    };

    let (sender, receiver) = mpsc::sync_channel(AUDIO_QUEUE_CAPACITY);
    let status = Arc::new(AudioStatus::default());
    let stream = match open_default_input(sender, status.clone()) {
        Ok(stream) => stream,
        Err(error) => {
            let _ = ready.send(Err(error));
            return;
        }
    };

    if let Err(error) = stream.play() {
        let message = format!("Could not start the microphone stream: {error}");
        let _ = ready.send(Err(message));
        return;
    }

    if ready.send(Ok(())).is_err() {
        drop(stream);
        return;
    }

    loop {
        if stop.load(Ordering::Acquire) {
            break;
        }

        if let Some(error) = status.take_error() {
            drop(stream);
            handler(WakeWordEvent::Failed(format!(
                "The wake-word microphone stopped: {error}"
            )));
            return;
        }

        if status.take_dropped() > 0 {
            if let Err(error) = detector.reset() {
                drop(stream);
                handler(WakeWordEvent::Failed(format!(
                    "Could not reset wake-word detection after an audio gap: {error}"
                )));
                return;
            }
        }

        match receiver.recv_timeout(AUDIO_WAIT) {
            Ok(samples) => match detector.process_audio(&samples) {
                Ok(Some(detection)) => {
                    let probability = detection.probability;
                    // Release the microphone before the widget starts speech
                    // capture in its WebView.
                    drop(stream);
                    if !stop.load(Ordering::Acquire) {
                        handler(WakeWordEvent::Detected { probability });
                    }
                    return;
                }
                Ok(None) => {}
                Err(error) => {
                    drop(stream);
                    handler(WakeWordEvent::Failed(format!(
                        "Wake-word inference failed: {error}"
                    )));
                    return;
                }
            },
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                drop(stream);
                handler(WakeWordEvent::Failed(
                    "The microphone audio queue was disconnected.".into(),
                ));
                return;
            }
        }
    }

    drop(stream);
}

fn open_default_input(
    sender: mpsc::SyncSender<[i16; AUDIO_BLOCK_SAMPLES]>,
    status: Arc<AudioStatus>,
) -> Result<Stream, String> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| "No default microphone is available.".to_string())?;
    let supported = device
        .default_input_config()
        .map_err(|error| format!("Could not read the default microphone format: {error}"))?;
    let format = supported.sample_format();
    let config = supported.config();

    match format {
        SampleFormat::I16 => build_stream(&device, &config, sender, status, |sample: i16| {
            sample as f32 / 32768.0
        }),
        SampleFormat::U16 => build_stream(&device, &config, sender, status, |sample: u16| {
            (sample as f32 - 32768.0) / 32768.0
        }),
        SampleFormat::F32 => build_stream(&device, &config, sender, status, |sample: f32| sample),
        other => Err(format!(
            "The default microphone uses an unsupported sample format: {other:?}"
        )),
    }
}

struct AudioPipeline {
    channels: usize,
    input_frames: usize,
    pending_input: Vec<f32>,
    pending_output: Vec<f32>,
    resampler: Option<Fft<f32>>,
    sender: mpsc::SyncSender<[i16; AUDIO_BLOCK_SAMPLES]>,
    status: Arc<AudioStatus>,
}

impl AudioPipeline {
    fn new(
        sample_rate: u32,
        channels: usize,
        sender: mpsc::SyncSender<[i16; AUDIO_BLOCK_SAMPLES]>,
        status: Arc<AudioStatus>,
    ) -> Result<Self, String> {
        if channels == 0 || sample_rate % 100 != 0 {
            return Err(format!(
                "Unsupported microphone format: {sample_rate} Hz, {channels} channels."
            ));
        }

        let input_frames = sample_rate as usize / 100;
        let resampler = if sample_rate == SAMPLE_RATE {
            None
        } else {
            Some(
                Fft::new(
                    sample_rate as usize,
                    SAMPLE_RATE as usize,
                    input_frames,
                    1,
                    1,
                    FixedSync::Input,
                )
                .map_err(|error| format!("Could not initialize the audio resampler: {error}"))?,
            )
        };

        Ok(Self {
            channels,
            input_frames,
            pending_input: Vec::new(),
            pending_output: Vec::new(),
            resampler,
            sender,
            status,
        })
    }

    fn push<T: Copy>(&mut self, data: &[T], convert: impl Fn(T) -> f32) -> Result<(), String> {
        for frame in data.chunks_exact(self.channels) {
            self.pending_input.push(
                frame.iter().copied().map(&convert).sum::<f32>() / self.channels as f32,
            );
        }

        while self.pending_input.len() >= self.input_frames {
            if let Some(resampler) = &mut self.resampler {
                let input = InterleavedSlice::new(
                    &self.pending_input[..self.input_frames],
                    1,
                    self.input_frames,
                )
                .map_err(|error| format!("Invalid microphone audio block: {error}"))?;
                self.pending_output.extend(
                    resampler
                        .process(&input, 0, None)
                        .map_err(|error| format!("Audio resampling failed: {error}"))?
                        .take_data(),
                );
            } else {
                self.pending_output
                    .extend_from_slice(&self.pending_input[..self.input_frames]);
            }

            self.pending_input.drain(..self.input_frames);

            while self.pending_output.len() >= AUDIO_BLOCK_SAMPLES {
                let mut block = [0_i16; AUDIO_BLOCK_SAMPLES];
                for (out, sample) in block.iter_mut().zip(&self.pending_output) {
                    *out = (sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
                }
                self.pending_output.drain(..AUDIO_BLOCK_SAMPLES);

                match self.sender.try_send(block) {
                    Ok(()) => {}
                    Err(mpsc::TrySendError::Full(_)) => {
                        self.status.dropped_blocks.fetch_add(1, Ordering::Relaxed);
                    }
                    Err(mpsc::TrySendError::Disconnected(_)) => {
                        return Err("Wake-word audio receiver was disconnected.".into());
                    }
                }
            }
        }

        Ok(())
    }
}

fn build_stream<T, F>(
    device: &Device,
    config: &StreamConfig,
    sender: mpsc::SyncSender<[i16; AUDIO_BLOCK_SAMPLES]>,
    status: Arc<AudioStatus>,
    convert: F,
) -> Result<Stream, String>
where
    T: cpal::SizedSample + Copy,
    F: Fn(T) -> f32 + Send + 'static,
{
    let mut pipeline = AudioPipeline::new(
        config.sample_rate.0,
        config.channels as usize,
        sender,
        status.clone(),
    )?;
    let stream_status = status.clone();

    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                if let Err(error) = pipeline.push(data, &convert) {
                    pipeline.status.report_error(error);
                }
            },
            move |error| stream_status.report_error(error.to_string()),
            None,
        )
        .map_err(|error| format!("Could not open the default microphone: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downmixes_stereo_to_mono_16khz_samples() {
        let (sender, receiver) = mpsc::sync_channel(1);
        let status = Arc::new(AudioStatus::default());
        let mut pipeline = AudioPipeline::new(SAMPLE_RATE, 2, sender, status).unwrap();
        pipeline
            .push(&[0.5_f32; AUDIO_BLOCK_SAMPLES * 2], |sample| sample)
            .unwrap();
        let block = receiver.try_recv().unwrap();
        assert!(block.iter().all(|sample| *sample == 16_383));
    }

    #[test]
    fn reports_a_full_audio_queue_without_blocking() {
        let (sender, _receiver) = mpsc::sync_channel(0);
        let status = Arc::new(AudioStatus::default());
        let mut pipeline = AudioPipeline::new(SAMPLE_RATE, 1, sender, status.clone()).unwrap();
        pipeline
            .push(&[0.0_f32; AUDIO_BLOCK_SAMPLES], |sample| sample)
            .unwrap();
        assert_eq!(status.take_dropped(), 1);
        assert_eq!(status.take_dropped(), 0);
    }

    #[test]
    fn rejects_unsupported_sample_rates() {
        let (sender, _receiver) = mpsc::sync_channel(1);
        let status = Arc::new(AudioStatus::default());
        assert!(AudioPipeline::new(44_117, 1, sender, status).is_err());
    }
}
