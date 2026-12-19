//! Low-overhead Windows Event Log subscriptions for relevant system failures.
//!
//! The subscription uses the Windows push model and asks only for future
//! warning/error records in the System and Application channels. The callback
//! extracts provider, event ID and severity only; event message/user payloads
//! are never forwarded to Jarvis.

use std::ffi::c_void;
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::thread::{self, JoinHandle};

use windows::core::PCWSTR;
use windows::Win32::System::EventLog::{
    EvtClose, EvtRender, EvtRenderEventXml, EvtSubscribe, EvtSubscribeActionDeliver,
    EvtSubscribeToFutureEvents, EVT_HANDLE,
};

const EVENT_QUERY: &str = "*[System[(Level=1 or Level=2 or Level=3)]]";
const MAX_EVENT_XML_BYTES: u32 = 128 * 1024;
const EVENT_QUEUE_CAPACITY: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowsEventNotice {
    pub key: String,
    pub title: String,
    pub summary: String,
    pub priority: String,
    pub confidence: u8,
}

struct CallbackContext {
    sender: SyncSender<WindowsEventNotice>,
}

pub struct WindowsEventMonitor {
    stop_sender: Option<mpsc::Sender<()>>,
    subscription_thread: Option<JoinHandle<()>>,
    worker_thread: Option<JoinHandle<()>>,
}

impl WindowsEventMonitor {
    /// Subscribe to future events and deliver only allow-listed failures.
    ///
    /// Subscription setup is synchronous so access errors can be reported.
    /// Event delivery itself is asynchronous and limited to a bounded queue.
    pub fn start<F>(handler: F) -> Result<Self, String>
    where
        F: Fn(WindowsEventNotice) + Send + 'static,
    {
        let (event_sender, event_receiver) =
            mpsc::sync_channel::<WindowsEventNotice>(EVENT_QUEUE_CAPACITY);

        let worker_thread = thread::Builder::new()
            .name("jarvis-windows-event-delivery".into())
            .spawn(move || run_event_worker(event_receiver, handler))
            .map_err(|error| format!("Could not start Windows event worker: {error}"))?;

        let callback_context = Box::new(CallbackContext {
            sender: event_sender,
        });
        // Moving a Box does not move its heap allocation. Keep that allocation
        // alive until after EvtClose cancels the associated subscription.
        let context_pointer = (&*callback_context as *const CallbackContext).cast::<c_void>();

        let mut subscriptions = Vec::new();
        let mut failures = Vec::new();

        for channel in ["System", "Application"] {
            let channel_wide = to_wide(channel);
            let query_wide = to_wide(EVENT_QUERY);
            let result = unsafe {
                EvtSubscribe(
                    None,
                    None,
                    PCWSTR(channel_wide.as_ptr()),
                    PCWSTR(query_wide.as_ptr()),
                    None,
                    Some(context_pointer),
                    Some(windows_event_callback),
                    EvtSubscribeToFutureEvents.0,
                )
            };

            match result {
                Ok(handle) => subscriptions.push(handle),
                Err(error) => failures.push(format!("{channel}: {error}")),
            }
        }

        if subscriptions.is_empty() {
            drop(callback_context);
            let _ = worker_thread.join();
            return Err(format!(
                "Windows Event Log subscriptions could not be opened ({})",
                failures.join("; ")
            ));
        }

        for failure in failures {
            eprintln!("Jarvis AI Windows Event Log warning: {failure}");
        }

        let (stop_sender, stop_receiver) = mpsc::channel();
        let subscription_thread = thread::spawn(move || {
            // This thread owns both native subscription handles and the
            // callback context. Closing the handles cancels future callbacks.
            let _ = stop_receiver.recv();
            for handle in subscriptions {
                if let Err(error) = unsafe { EvtClose(handle) } {
                    eprintln!("Jarvis AI could not close an Event Log subscription: {error}");
                }
            }
            drop(callback_context);
        });

        Ok(Self {
            stop_sender: Some(stop_sender),
            subscription_thread: Some(subscription_thread),
            worker_thread: Some(worker_thread),
        })
    }

    /// Cancel native subscriptions before joining the delivery worker.
    pub fn stop(&mut self) {
        if let Some(sender) = self.stop_sender.take() {
            let _ = sender.send(());
        }
        if let Some(thread) = self.subscription_thread.take() {
            let _ = thread.join();
        }
        if let Some(thread) = self.worker_thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for WindowsEventMonitor {
    fn drop(&mut self) {
        self.stop();
    }
}

fn run_event_worker<F>(receiver: Receiver<WindowsEventNotice>, handler: F)
where
    F: Fn(WindowsEventNotice),
{
    while let Ok(notice) = receiver.recv() {
        handler(notice);
    }
}

fn to_wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe extern "system" fn windows_event_callback(
    action: windows::Win32::System::EventLog::EVT_SUBSCRIBE_NOTIFY_ACTION,
    user_context: *const c_void,
    event: EVT_HANDLE,
) -> u32 {
    if action != EvtSubscribeActionDeliver || user_context.is_null() {
        return 0;
    }

    // The Event handle is valid only during this callback. Render and reduce
    // it to non-sensitive metadata before enqueueing; never pass it elsewhere.
    let context = unsafe { &*(user_context.cast::<CallbackContext>()) };
    if let Some(xml) = unsafe { render_event_xml(event) } {
        if let Some(notice) = parse_and_classify_event(&xml) {
            // Never block Windows Event Log delivery. Drop the event if the
            // bounded queue is full rather than back-pressure the service.
            let _ = context.sender.try_send(notice);
        }
    }

    0
}

unsafe fn render_event_xml(event: EVT_HANDLE) -> Option<String> {
    let mut bytes_required = 0u32;
    let mut property_count = 0u32;

    // The first call asks Windows for the required buffer size.
    let _ = unsafe {
        EvtRender(
            None,
            event,
            EvtRenderEventXml.0,
            0,
            None,
            &mut bytes_required,
            &mut property_count,
        )
    };

    if bytes_required == 0 || bytes_required > MAX_EVENT_XML_BYTES {
        return None;
    }

    let word_count = (bytes_required as usize).div_ceil(std::mem::size_of::<u16>());
    let mut buffer = vec![0u16; word_count];
    unsafe {
        EvtRender(
            None,
            event,
            EvtRenderEventXml.0,
            bytes_required,
            Some(buffer.as_mut_ptr().cast::<c_void>()),
            &mut bytes_required,
            &mut property_count,
        )
    }
    .ok()?;

    let end = buffer
        .iter()
        .position(|word| *word == 0)
        .unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..end]))
}

fn element_text<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let opening = format!("<{tag}");
    let start = xml.find(&opening)?;
    let header_end = xml[start..].find('>')? + start + 1;
    let closing = format!("</{tag}>");
    let end = xml[header_end..].find(&closing)? + header_end;
    let value = xml[header_end..end].trim();
    (!value.is_empty()).then_some(value)
}

fn element_attribute(xml: &str, tag: &str, attribute: &str) -> Option<String> {
    let opening = format!("<{tag}");
    let start = xml.find(&opening)?;
    let header_end = xml[start..].find('>')? + start;
    let header = &xml[start..=header_end];
    let marker = format!("{attribute}=\"");
    let value_start = header.find(&marker)? + marker.len();
    let value_end = header[value_start..].find('"')? + value_start;
    let value = &header[value_start..value_end];
    (!value.is_empty()).then(|| value.to_string())
}

fn parse_and_classify_event(xml: &str) -> Option<WindowsEventNotice> {
    let provider = element_attribute(xml, "Provider", "Name")?;
    let event_id = element_text(xml, "EventID")?.parse::<u32>().ok()?;
    let level = element_text(xml, "Level")?.parse::<u8>().ok()?;
    let channel = element_text(xml, "Channel")?;
    classify_event(channel, &provider, event_id, level)
}

fn classify_event(
    channel: &str,
    provider: &str,
    event_id: u32,
    level: u8,
) -> Option<WindowsEventNotice> {
    let provider_normalized = provider.to_ascii_lowercase();
    let channel_normalized = channel.to_ascii_lowercase();

    let (title, summary, priority) = match (
        channel_normalized.as_str(),
        provider_normalized.as_str(),
        event_id,
    ) {
        ("application", "application error", 1000)
        | ("application", "windows error reporting", 1001)
        | ("application", ".net runtime", 1026) => (
            "Falha em aplicativo",
            "O Windows registrou uma falha em um aplicativo. O texto detalhado do registro não foi coletado.",
            "important",
        ),
        ("system", "disk", 7) => (
            "Problema no armazenamento",
            "O Windows registrou um erro de leitura ou gravação em um dispositivo de armazenamento. Verifique a integridade do disco.",
            "critical",
        ),
        // Event ID 51 can be benign in documented cases (for example,
        // inserting blank optical media), so surface it quietly.
        ("system", "disk", 51) => (
            "Aviso de armazenamento",
            "O Windows registrou uma operação de leitura/gravação que merece observação. Em algumas situações esse evento pode ser benigno.",
            "informational",
        ),
        ("system", "disk", 153) => (
            "Instabilidade no armazenamento",
            "O Windows registrou uma operação de armazenamento que precisou ser repetida ou apresentou erro.",
            "important",
        ),
        ("system", "ntfs", 50 | 55 | 98 | 140)
        | ("system", "ftdisk", 50) => (
            "Aviso no sistema de arquivos",
            "O Windows registrou um problema de gravação ou integridade do sistema de arquivos. Confira os dados importantes e a saúde do armazenamento.",
            "critical",
        ),
        ("system", "microsoft-windows-kernel-power", 41)
        | ("system", "eventlog", 6008) => (
            "Reinicialização inesperada",
            "O Windows registrou que o computador foi reiniciado sem um encerramento normal.",
            "important",
        ),
        ("system", "microsoft-windows-dns-client", 1014) => (
            "Problema de conexão",
            "O Windows registrou uma falha na resolução de nomes DNS, que pode afetar o acesso à internet.",
            "important",
        ),
        ("system", "tcpip", 4199) => (
            "Conflito de rede",
            "O Windows registrou um conflito de endereço de rede.",
            "important",
        ),
        _ => return None,
    };

    let confidence = match level {
        1 => 98,
        2 => 94,
        3 => 86,
        _ => return None,
    };

    Some(WindowsEventNotice {
        key: format!("windows-event:{channel_normalized}:{provider_normalized}:{event_id}"),
        title: title.to_string(),
        summary: summary.to_string(),
        priority: priority.to_string(),
        confidence,
    })
}

#[cfg(test)]
mod tests {
    use super::{classify_event, parse_and_classify_event};

    #[test]
    fn parses_and_classifies_only_event_metadata() {
        let xml = r#"
            <Event>
              <System>
                <Provider Name="Application Error" />
                <EventID>1000</EventID>
                <Level>2</Level>
                <Channel>Application</Channel>
              </System>
              <EventData><Data>private process details</Data></EventData>
            </Event>
        "#;

        let notice = parse_and_classify_event(xml).expect("known application failure");
        assert_eq!(notice.priority, "important");
        assert!(notice.summary.contains("não foi coletado"));
        assert!(!notice.summary.contains("private process details"));
    }

    #[test]
    fn ignores_unlisted_providers_and_event_ids() {
        assert!(classify_event("Application", "Unknown Provider", 1000, 2).is_none());
        assert!(classify_event("Application", "Application Error", 9999, 2).is_none());
        assert!(classify_event("System", "Disk", 7, 4).is_none());
    }

    #[test]
    fn treats_disk_event_51_as_a_quiet_advisory() {
        let notice = classify_event("System", "Disk", 51, 3).unwrap();
        assert_eq!(notice.priority, "informational");
    }

    #[test]
    fn recognizes_documented_ntfs_write_and_corruption_events() {
        assert_eq!(
            classify_event("System", "Ntfs", 50, 2).map(|event| event.priority),
            Some("critical".to_string())
        );
        assert_eq!(
            classify_event("System", "Ntfs", 140, 2).map(|event| event.priority),
            Some("critical".to_string())
        );
    }

    #[test]
    fn recognizes_storage_and_network_faults() {
        assert_eq!(
            classify_event("System", "Disk", 7, 2).map(|event| event.priority),
            Some("critical".to_string())
        );
        assert_eq!(
            classify_event("System", "Microsoft-Windows-DNS-Client", 1014, 3)
                .map(|event| event.priority),
            Some("important".to_string())
        );
    }
}
