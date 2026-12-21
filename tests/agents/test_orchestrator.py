"""Tests for the OrchestratorAgent."""

from __future__ import annotations

import json
import threading
import time
from unittest.mock import MagicMock

import pytest

from openjarvis.agents._stubs import AgentContext
from openjarvis.agents.orchestrator import OrchestratorAgent
from openjarvis.core.events import EventBus, EventType
from openjarvis.core.types import Conversation, Message, Role, ToolResult
from openjarvis.server.desktop_action_bridge import (
    get_current_desktop_action_session,
    reset_current_desktop_action_session,
    set_current_desktop_action_session,
)
from openjarvis.tools._stubs import BaseTool, ToolSpec
from openjarvis.tools.desktop_control import DesktopActionTool

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


class _CalculatorStub(BaseTool):
    tool_id = "calculator"

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name="calculator",
            description="Math calculator.",
            parameters={
                "type": "object",
                "properties": {"expression": {"type": "string"}},
                "required": ["expression"],
            },
        )

    def execute(self, **params) -> ToolResult:
        expr = params.get("expression", "0")
        try:
            val = eval(expr)  # noqa: S307 — safe in tests
        except Exception as e:
            return ToolResult(tool_name="calculator", content=str(e), success=False)
        return ToolResult(tool_name="calculator", content=str(val), success=True)


class _ThinkStub(BaseTool):
    tool_id = "think"

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name="think",
            description="Thinking tool.",
            parameters={
                "type": "object",
                "properties": {"thought": {"type": "string"}},
            },
        )

    def execute(self, **params) -> ToolResult:
        return ToolResult(
            tool_name="think",
            content=params.get("thought", ""),
            success=True,
        )


def _make_engine_no_tools(content: str = "Final answer.") -> MagicMock:
    """Engine that never returns tool calls."""
    engine = MagicMock()
    engine.engine_id = "mock"
    engine.generate.return_value = {
        "content": content,
        "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
        "model": "test-model",
        "finish_reason": "stop",
    }
    return engine


def _make_engine_with_tool_call(
    tool_name: str = "calculator",
    arguments: str = '{"expression":"2+2"}',
    tool_call_id: str = "call_1",
    final_content: str = "The answer is 4.",
) -> MagicMock:
    """Engine that returns one tool call then a final answer."""
    engine = MagicMock()
    engine.engine_id = "mock"
    engine.generate.side_effect = [
        # First call: tool call
        {
            "content": "",
            "tool_calls": [
                {"id": tool_call_id, "name": tool_name, "arguments": arguments}
            ],
            "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
            "model": "test-model",
            "finish_reason": "tool_calls",
        },
        # Second call: final answer
        {
            "content": final_content,
            "usage": {"prompt_tokens": 15, "completion_tokens": 5, "total_tokens": 20},
            "model": "test-model",
            "finish_reason": "stop",
        },
    ]
    return engine


def _make_engine_multi_tool() -> MagicMock:
    """Engine that calls multiple tools in one turn."""
    engine = MagicMock()
    engine.engine_id = "mock"
    engine.generate.side_effect = [
        {
            "content": "",
            "tool_calls": [
                {
                    "id": "call_1",
                    "name": "calculator",
                    "arguments": '{"expression":"2+2"}',
                },
                {
                    "id": "call_2",
                    "name": "think",
                    "arguments": '{"thought":"thinking..."}',
                },
            ],
            "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
            "model": "test-model",
            "finish_reason": "tool_calls",
        },
        {
            "content": "Done.",
            "usage": {"prompt_tokens": 20, "completion_tokens": 3, "total_tokens": 23},
            "model": "test-model",
            "finish_reason": "stop",
        },
    ]
    return engine


class _InvalidDecision:
    def __bool__(self):
        raise AssertionError("Governance decisions must not invoke truthiness")


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


class TestOrchestratorAgent:
    def test_agent_id(self):
        engine = _make_engine_no_tools()
        agent = OrchestratorAgent(engine, "test-model")
        assert agent.agent_id == "orchestrator"

    def test_capability_policy_is_forwarded_to_tool_executor(self):
        policy = MagicMock()
        agent = OrchestratorAgent(
            _make_engine_no_tools(),
            "test-model",
            capability_policy=policy,
        )
        assert agent._executor._capability_policy is policy

    def test_no_tools_single_turn(self):
        engine = _make_engine_no_tools("Hello!")
        agent = OrchestratorAgent(engine, "test-model")
        result = agent.run("Hello")
        assert result.content == "Hello!"
        assert result.turns == 1
        assert result.tool_results == []

    def test_single_tool_call(self):
        engine = _make_engine_with_tool_call()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
        )
        result = agent.run("What is 2+2?")
        assert result.content == "The answer is 4."
        assert result.turns == 2
        assert len(result.tool_results) == 1
        assert result.tool_results[0].tool_name == "calculator"
        assert result.tool_results[0].content == "4"

    def test_multiple_tool_calls_same_turn(self):
        engine = _make_engine_multi_tool()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub(), _ThinkStub()],
        )
        result = agent.run("Think and calculate.")
        assert result.content == "Done."
        assert result.turns == 2
        assert len(result.tool_results) == 2

    def test_desktop_actions_wait_for_results_between_model_turns(self):
        executed = []
        active = 0
        max_active = 0
        active_lock = threading.Lock()

        class _DesktopActionStub(BaseTool):
            @property
            def spec(self) -> ToolSpec:
                return ToolSpec(
                    name="desktop_action",
                    description="Test native desktop action.",
                    parameters={
                        "type": "object",
                        "properties": {"step": {"type": "integer"}},
                        "required": ["step"],
                    },
                )

            def execute(self, **params) -> ToolResult:
                nonlocal active, max_active
                with active_lock:
                    active += 1
                    max_active = max(max_active, active)
                try:
                    step = params["step"]
                    executed.append(step)
                    time.sleep(0.05)
                    return ToolResult(
                        tool_name=self.spec.name,
                        content=str(step),
                        success=True,
                    )
                finally:
                    with active_lock:
                        active -= 1

        engine = MagicMock()
        engine.engine_id = "mock"
        responses = [
            {
                "content": "",
                "tool_calls": [
                    {
                        "id": "desktop_1",
                        "name": "desktop_action",
                        "arguments": '{"step":1}',
                    },
                    {
                        "id": "desktop_2",
                        "name": "desktop_action",
                        "arguments": '{"step":2}',
                    },
                ],
                "usage": {
                    "prompt_tokens": 5,
                    "completion_tokens": 3,
                    "total_tokens": 8,
                },
                "model": "test-model",
                "finish_reason": "tool_calls",
            },
            {
                "content": "",
                "tool_calls": [
                    {
                        "id": "desktop_3",
                        "name": "desktop_action",
                        "arguments": '{"step":2}',
                    }
                ],
                "usage": {
                    "prompt_tokens": 10,
                    "completion_tokens": 3,
                    "total_tokens": 13,
                },
                "model": "test-model",
                "finish_reason": "tool_calls",
            },
            {
                "content": "Done.",
                "usage": {
                    "prompt_tokens": 15,
                    "completion_tokens": 3,
                    "total_tokens": 18,
                },
                "model": "test-model",
                "finish_reason": "stop",
            },
        ]
        observed_turn_messages = []

        def generate(messages, **kwargs):
            observed_turn_messages.append(list(messages))
            return responses.pop(0)

        engine.generate.side_effect = generate
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_DesktopActionStub()],
            parallel_tools=True,
        )

        result = agent.run("Perform two dependent desktop actions.")

        assert result.content == "Done."
        assert result.turns == 3
        assert executed == [1, 2]
        assert max_active == 1
        assert [item.success for item in result.tool_results] == [True, False, True]
        assert [item.content for item in result.tool_results] == [
            "1",
            (
                "Only one native desktop action may run per model turn. "
                "Wait for the previous action's result before requesting "
                "the next operation."
            ),
            "2",
        ]

        second_turn_messages = observed_turn_messages[1]
        tool_feedback = [
            message for message in second_turn_messages if message.role == Role.TOOL
        ]
        assert [message.content for message in tool_feedback] == [
            "1",
            (
                "Only one native desktop action may run per model turn. "
                "Wait for the previous action's result before requesting "
                "the next operation."
            ),
        ]

    def test_with_context_conversation(self):
        engine = _make_engine_no_tools()
        agent = OrchestratorAgent(engine, "test-model")
        conv = Conversation()
        conv.add(Message(role=Role.SYSTEM, content="Be helpful."))
        ctx = AgentContext(conversation=conv)
        agent.run("Hi", context=ctx)
        call_args = engine.generate.call_args
        messages = call_args[0][0]
        assert len(messages) == 2
        assert messages[0].role == Role.SYSTEM

    def test_tools_passed_to_engine(self):
        engine = _make_engine_no_tools()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
        )
        agent.run("Hello")
        call_kwargs = engine.generate.call_args[1]
        assert "tools" in call_kwargs
        assert len(call_kwargs["tools"]) == 1

    def test_no_tools_no_tools_kwarg(self):
        engine = _make_engine_no_tools()
        agent = OrchestratorAgent(engine, "test-model")
        agent.run("Hello")
        call_kwargs = engine.generate.call_args[1]
        assert "tools" not in call_kwargs

    def test_max_turns_exceeded(self):
        """When the engine keeps returning tool calls, stop after max_turns."""
        engine = MagicMock()
        engine.engine_id = "mock"
        engine.generate.return_value = {
            "content": "",
            "tool_calls": [
                {"id": "c1", "name": "calculator", "arguments": '{"expression":"1+1"}'}
            ],
            "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
            "model": "test-model",
            "finish_reason": "tool_calls",
        }
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
            max_turns=3,
        )
        result = agent.run("Loop forever")
        assert result.turns == 3
        assert result.metadata.get("max_turns_exceeded") is True

    def test_unknown_tool_in_response(self):
        engine = _make_engine_with_tool_call(
            tool_name="unknown_tool",
            arguments="{}",
            final_content="Handled.",
        )
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
        )
        result = agent.run("Use unknown tool")
        assert result.content == "Handled."
        assert len(result.tool_results) == 1
        assert result.tool_results[0].success is False

    def test_temperature_passthrough(self):
        engine = _make_engine_no_tools()
        agent = OrchestratorAgent(engine, "test-model", temperature=0.1)
        agent.run("Hello")
        call_kwargs = engine.generate.call_args[1]
        assert call_kwargs["temperature"] == 0.1

    def test_max_tokens_passthrough(self):
        engine = _make_engine_no_tools()
        agent = OrchestratorAgent(engine, "test-model", max_tokens=256)
        agent.run("Hello")
        call_kwargs = engine.generate.call_args[1]
        assert call_kwargs["max_tokens"] == 256

    def test_event_bus_agent_events(self):
        bus = EventBus(record_history=True)
        engine = _make_engine_no_tools()
        agent = OrchestratorAgent(engine, "test-model", bus=bus)
        agent.run("Hello")
        event_types = [e.event_type for e in bus.history]
        assert EventType.AGENT_TURN_START in event_types
        assert EventType.AGENT_TURN_END in event_types

    def test_event_bus_inference_events(self):
        """INFERENCE_START/END are now published by InstrumentedEngine,
        not by agents directly.  Agent tests verify agent-level events."""
        bus = EventBus(record_history=True)
        engine = _make_engine_no_tools()
        agent = OrchestratorAgent(engine, "test-model", bus=bus)
        agent.run("Hello")
        event_types = [e.event_type for e in bus.history]
        assert EventType.AGENT_TURN_START in event_types
        assert EventType.AGENT_TURN_END in event_types

    def test_event_bus_tool_events(self):
        bus = EventBus(record_history=True)
        engine = _make_engine_with_tool_call()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
            bus=bus,
        )
        agent.run("Calc 2+2")
        event_types = [e.event_type for e in bus.history]
        assert EventType.TOOL_CALL_START in event_types
        assert EventType.TOOL_CALL_END in event_types

    def test_messages_accumulate(self):
        """After tool call, messages include assistant + tool messages."""
        engine = _make_engine_with_tool_call()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
        )
        agent.run("What is 2+2?")
        # Second call should include accumulated messages
        second_call = engine.generate.call_args_list[1]
        messages = second_call[0][0]
        roles = [m.role for m in messages]
        assert Role.ASSISTANT in roles
        assert Role.TOOL in roles

    def test_tool_message_has_tool_call_id(self):
        engine = _make_engine_with_tool_call(tool_call_id="abc123")
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
        )
        agent.run("What is 2+2?")
        second_call = engine.generate.call_args_list[1]
        messages = second_call[0][0]
        tool_msgs = [m for m in messages if m.role == Role.TOOL]
        assert len(tool_msgs) == 1
        assert tool_msgs[0].tool_call_id == "abc123"

    def test_no_bus_works(self):
        engine = _make_engine_with_tool_call()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
        )
        result = agent.run("What is 2+2?")
        assert result.content == "The answer is 4."

    def test_empty_tools_list(self):
        engine = _make_engine_no_tools()
        agent = OrchestratorAgent(engine, "test-model", tools=[])
        result = agent.run("Hello")
        assert result.content == "Final answer."

    def test_three_turn_conversation(self):
        """Engine calls a tool twice before answering."""
        engine = MagicMock()
        engine.engine_id = "mock"
        engine.generate.side_effect = [
            {
                "content": "",
                "tool_calls": [
                    {
                        "id": "c1",
                        "name": "calculator",
                        "arguments": '{"expression":"2+2"}',
                    }
                ],
                "usage": {
                    "prompt_tokens": 5,
                    "completion_tokens": 3,
                    "total_tokens": 8,
                },
                "model": "test-model",
                "finish_reason": "tool_calls",
            },
            {
                "content": "",
                "tool_calls": [
                    {
                        "id": "c2",
                        "name": "calculator",
                        "arguments": '{"expression":"4*3"}',
                    }
                ],
                "usage": {
                    "prompt_tokens": 15,
                    "completion_tokens": 3,
                    "total_tokens": 18,
                },
                "model": "test-model",
                "finish_reason": "tool_calls",
            },
            {
                "content": "2+2=4, 4*3=12",
                "usage": {
                    "prompt_tokens": 25,
                    "completion_tokens": 5,
                    "total_tokens": 30,
                },
                "model": "test-model",
                "finish_reason": "stop",
            },
        ]
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
        )
        result = agent.run("Calculate")
        assert result.turns == 3
        assert len(result.tool_results) == 2
        assert result.tool_results[0].content == "4"
        assert result.tool_results[1].content == "12"

    def test_tool_result_latency_tracked(self):
        engine = _make_engine_with_tool_call()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
        )
        result = agent.run("What is 2+2?")
        assert result.tool_results[0].latency_seconds >= 0

    def test_max_turns_1(self):
        """With max_turns=1 and a tool call, should stop after 1 turn."""
        engine = MagicMock()
        engine.engine_id = "mock"
        engine.generate.return_value = {
            "content": "",
            "tool_calls": [
                {"id": "c1", "name": "calculator", "arguments": '{"expression":"1"}'}
            ],
            "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
            "model": "test-model",
            "finish_reason": "tool_calls",
        }
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
            max_turns=1,
        )
        result = agent.run("Calc")
        assert result.turns == 1
        assert result.metadata.get("max_turns_exceeded") is True

    def test_agent_turn_end_data_no_tools(self):
        bus = EventBus(record_history=True)
        engine = _make_engine_no_tools("reply")
        agent = OrchestratorAgent(engine, "test-model", bus=bus)
        agent.run("Hi")
        end = [e for e in bus.history if e.event_type == EventType.AGENT_TURN_END][0]
        assert end.data["turns"] == 1
        assert end.data["content_length"] == 5

    def test_result_content_on_max_turns(self):
        engine = MagicMock()
        engine.engine_id = "mock"
        engine.generate.return_value = {
            "content": "partial",
            "tool_calls": [
                {"id": "c1", "name": "calculator", "arguments": '{"expression":"1"}'}
            ],
            "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
            "model": "test-model",
            "finish_reason": "tool_calls",
        }
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
            max_turns=2,
        )
        result = agent.run("Calc")
        # Should use the partial content if available
        assert result.content == "partial"


class TestOrchestratorStructuredMode:
    """Tests for the structured (THOUGHT/TOOL/INPUT/FINAL_ANSWER) mode."""

    def test_structured_mode_final_answer(self):
        """Structured mode should parse FINAL_ANSWER: correctly."""
        engine = MagicMock()
        engine.engine_id = "mock"
        engine.generate.return_value = {
            "content": "THOUGHT: Easy question.\nFINAL_ANSWER: Paris",
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            "model": "test-model",
            "finish_reason": "stop",
        }
        agent = OrchestratorAgent(
            engine,
            "test-model",
            mode="structured",
        )
        result = agent.run("What is the capital of France?")
        assert result.content == "Paris"
        assert result.turns == 1
        assert result.tool_results == []

    def test_structured_mode_tool_call(self):
        """Parse TOOL:/INPUT:, execute tool, return final answer."""
        engine = MagicMock()
        engine.engine_id = "mock"
        engine.generate.side_effect = [
            {
                "content": (
                    "THOUGHT: Need to calculate.\n"
                    "TOOL: calculator\n"
                    'INPUT: {"expression":"2+2"}'
                ),
                "usage": {
                    "prompt_tokens": 10,
                    "completion_tokens": 10,
                    "total_tokens": 20,
                },
                "model": "test-model",
                "finish_reason": "stop",
            },
            {
                "content": ("THOUGHT: Got 4.\nFINAL_ANSWER: The answer is 4."),
                "usage": {
                    "prompt_tokens": 20,
                    "completion_tokens": 10,
                    "total_tokens": 30,
                },
                "model": "test-model",
                "finish_reason": "stop",
            },
        ]
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
            mode="structured",
        )
        result = agent.run("What is 2+2?")
        assert result.content == "The answer is 4."
        assert result.turns == 2
        assert len(result.tool_results) == 1
        assert result.tool_results[0].tool_name == "calculator"
        assert result.tool_results[0].content == "4"

    def test_structured_mode_enriched_descriptions(self):
        """Structured mode system prompt should contain enriched tool descriptions."""
        engine = MagicMock()
        engine.engine_id = "mock"
        engine.generate.return_value = {
            "content": "FINAL_ANSWER: ok",
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            "model": "test-model",
            "finish_reason": "stop",
        }
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
            mode="structured",
        )
        agent.run("Hello")
        call_args = engine.generate.call_args
        messages = call_args[0][0]
        system_msg = messages[0].content
        assert "### calculator" in system_msg
        assert "expression" in system_msg


class TestOrchestratorParallelTools:
    """Tests for parallel tool execution."""

    def test_parallel_tool_execution(self):
        """Multiple tool calls execute in parallel and return in correct order."""

        class _SlowTool(BaseTool):
            tool_id = "slow"

            @property
            def spec(self) -> ToolSpec:
                return ToolSpec(
                    name="slow",
                    description="Slow tool.",
                    parameters={
                        "type": "object",
                        "properties": {"id": {"type": "string"}},
                    },
                )

            def execute(self, **params) -> ToolResult:
                time.sleep(0.1)  # Simulate slow operation
                return ToolResult(
                    tool_name="slow",
                    content=f"result_{params.get('id', '')}",
                    success=True,
                )

        engine = MagicMock()
        engine.engine_id = "mock"
        engine.generate.side_effect = [
            {
                "content": "",
                "tool_calls": [
                    {"id": "c1", "name": "slow", "arguments": '{"id":"1"}'},
                    {"id": "c2", "name": "slow", "arguments": '{"id":"2"}'},
                    {"id": "c3", "name": "slow", "arguments": '{"id":"3"}'},
                ],
                "usage": {
                    "prompt_tokens": 5,
                    "completion_tokens": 3,
                    "total_tokens": 8,
                },
                "model": "test-model",
                "finish_reason": "tool_calls",
            },
            {
                "content": "All done.",
                "usage": {
                    "prompt_tokens": 20,
                    "completion_tokens": 3,
                    "total_tokens": 23,
                },
                "model": "test-model",
                "finish_reason": "stop",
            },
        ]

        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_SlowTool()],
            parallel_tools=True,
        )
        t0 = time.time()
        result = agent.run("Do things")
        elapsed = time.time() - t0

        assert result.content == "All done."
        assert len(result.tool_results) == 3
        # Results should be in original order
        assert result.tool_results[0].content == "result_1"
        assert result.tool_results[1].content == "result_2"
        assert result.tool_results[2].content == "result_3"
        # Should be parallel — 3 tools at 0.1s each should take < 0.25s, not 0.3s+
        assert elapsed < 0.25

    def test_sequential_tool_execution(self):
        """parallel_tools=False runs tools sequentially."""
        engine = _make_engine_multi_tool()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub(), _ThinkStub()],
            parallel_tools=False,
        )
        result = agent.run("Do things")
        assert result.content == "Done."
        assert len(result.tool_results) == 2

    def test_single_tool_call_no_parallel(self):
        """Single tool call should not use parallel path even if parallel_tools=True."""
        engine = _make_engine_with_tool_call()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
            parallel_tools=True,
        )
        result = agent.run("What is 2+2?")
        assert result.content == "The answer is 4."


class TestOrchestratorGovernanceHook:
    """Tests for the optional before_tool_call governance hook."""

    def test_no_hook_runs_tool_normally(self):
        """Without a hook, tool execution is unchanged."""
        engine = _make_engine_with_tool_call()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
        )
        result = agent.run("What is 2+2?")
        assert result.content == "The answer is 4."
        assert result.tool_results[0].success is True
        assert result.tool_results[0].content == "4"

    def test_hook_returning_true_allows_tool(self):
        """Hook returning True allows the tool to execute normally."""
        engine = _make_engine_with_tool_call()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
            before_tool_call=lambda name, args: True,
        )
        result = agent.run("What is 2+2?")
        assert result.tool_results[0].success is True
        assert result.tool_results[0].content == "4"

    def test_hook_returning_false_blocks_tool(self):
        """Hook returning False injects a denial; the tool is never executed."""
        executed = []

        class _TrackedCalculator(_CalculatorStub):
            def execute(self, **params) -> ToolResult:
                executed.append(params)
                return super().execute(**params)

        engine = _make_engine_with_tool_call()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_TrackedCalculator()],
            before_tool_call=lambda name, args: False,
        )
        result = agent.run("What is 2+2?")
        assert executed == [], "tool must not be called when hook returns False"
        assert result.tool_results[0].success is False
        assert "[Governance]" in result.tool_results[0].content

    def test_hook_receives_correct_tool_name_and_args(self):
        """The hook is called with the exact tool name and parsed argument dict."""
        calls: list[tuple] = []

        def _hook(name: str, args: dict) -> bool:
            calls.append((name, args))
            return True

        engine = _make_engine_with_tool_call(
            tool_name="calculator",
            arguments='{"expression":"3*7"}',
        )
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_CalculatorStub()],
            before_tool_call=_hook,
        )
        agent.run("Calculate")
        assert len(calls) == 1
        assert calls[0][0] == "calculator"
        assert calls[0][1] == {"expression": "3*7"}

    def test_hook_denial_in_parallel_mode(self):
        """Hook returning False blocks tools in the parallel execution path."""
        executed = []

        class _TrackedCalculator(_CalculatorStub):
            def execute(self, **params) -> ToolResult:
                executed.append(params)
                return super().execute(**params)

        engine = _make_engine_multi_tool()
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_TrackedCalculator(), _ThinkStub()],
            parallel_tools=True,
            before_tool_call=lambda name, args: False,
        )
        result = agent.run("Think and calculate.")
        assert executed == [], "no tool must execute when hook denies"
        assert len(result.tool_results) == 2
        assert all(not tr.success for tr in result.tool_results)
        assert all("[Governance]" in tr.content for tr in result.tool_results)

    def test_hook_denial_in_structured_mode(self):
        """Hook returning False blocks a tool in structured (ReAct) mode."""
        executed = []

        class _TrackedCalculator(_CalculatorStub):
            def execute(self, **params) -> ToolResult:
                executed.append(params)
                return super().execute(**params)

        engine = MagicMock()
        engine.engine_id = "mock"
        engine.generate.side_effect = [
            {
                "content": (
                    "THOUGHT: Need to calculate.\n"
                    "TOOL: calculator\n"
                    'INPUT: {"expression":"2+2"}'
                ),
                "usage": {
                    "prompt_tokens": 10,
                    "completion_tokens": 10,
                    "total_tokens": 20,
                },
                "model": "test-model",
                "finish_reason": "stop",
            },
            {
                "content": "THOUGHT: Blocked.\nFINAL_ANSWER: Could not calculate.",
                "usage": {
                    "prompt_tokens": 20,
                    "completion_tokens": 10,
                    "total_tokens": 30,
                },
                "model": "test-model",
                "finish_reason": "stop",
            },
        ]
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=[_TrackedCalculator()],
            mode="structured",
            before_tool_call=lambda name, args: False,
        )
        result = agent.run("What is 2+2?")
        assert executed == [], "tool must not execute when hook denies"
        assert len(result.tool_results) == 1
        assert result.tool_results[0].success is False
        assert "[Governance]" in result.tool_results[0].content

    def test_hook_exception_fails_closed_without_aborting_agent(self):
        """A broken policy integration denies the call instead of crashing."""
        executed = []

        class _TrackedCalculator(_CalculatorStub):
            def execute(self, **params) -> ToolResult:
                executed.append(params)
                return super().execute(**params)

        def _broken_hook(name: str, args: dict) -> bool:
            raise RuntimeError("policy service unavailable")

        agent = OrchestratorAgent(
            _make_engine_with_tool_call(),
            "test-model",
            tools=[_TrackedCalculator()],
            before_tool_call=_broken_hook,
        )

        result = agent.run("What is 2+2?")

        assert result.content == "The answer is 4."
        assert executed == []
        assert result.tool_results[0].success is False
        assert "governance check failed" in result.tool_results[0].content

    def test_parallel_hook_callbacks_are_serialized(self):
        """Policy callbacks run deterministically before parallel tool work."""
        state_lock = threading.Lock()
        active_callbacks = 0
        overlapped = False
        callback_threads: list[int] = []
        caller_thread = threading.get_ident()

        def _stateful_hook(name: str, args: dict) -> bool:
            nonlocal active_callbacks, overlapped
            with state_lock:
                active_callbacks += 1
                overlapped = overlapped or active_callbacks > 1
                callback_threads.append(threading.get_ident())
            time.sleep(0.03)
            with state_lock:
                active_callbacks -= 1
            return True

        agent = OrchestratorAgent(
            _make_engine_multi_tool(),
            "test-model",
            tools=[_CalculatorStub(), _ThinkStub()],
            parallel_tools=True,
            before_tool_call=_stateful_hook,
        )

        result = agent.run("Think and calculate.")

        assert all(tool_result.success for tool_result in result.tool_results)
        assert overlapped is False
        assert callback_threads == [caller_thread, caller_thread]

    def test_parallel_hook_failure_denies_only_that_call(self):
        """One failed decision cannot abort other calls in the same batch."""

        def _partially_broken_hook(name: str, args: dict) -> bool:
            if name == "calculator":
                raise RuntimeError("policy service unavailable")
            return True

        agent = OrchestratorAgent(
            _make_engine_multi_tool(),
            "test-model",
            tools=[_CalculatorStub(), _ThinkStub()],
            parallel_tools=True,
            before_tool_call=_partially_broken_hook,
        )

        result = agent.run("Think and calculate.")

        assert result.tool_results[0].success is False
        assert "governance check failed" in result.tool_results[0].content
        assert result.tool_results[1].success is True

    def test_non_object_arguments_fail_closed(self):
        """The documented dict callback never receives a list or scalar."""
        calls = []

        def _hook(name: str, args: dict) -> bool:
            calls.append((name, args))
            return True

        agent = OrchestratorAgent(
            _make_engine_with_tool_call(arguments='["2+2"]'),
            "test-model",
            tools=[_CalculatorStub()],
            before_tool_call=_hook,
        )

        result = agent.run("What is 2+2?")

        assert calls == []
        assert result.tool_results[0].success is False
        assert "not an object" in result.tool_results[0].content

    @pytest.mark.parametrize(
        "decision",
        [
            "deny",
            "BLOCK",
            {"decision": "block"},
            1,
            object(),
            None,
            False,
            0,
            "",
            [],
            _InvalidDecision(),
        ],
        ids=[
            "str-deny",
            "str-block",
            "dict",
            "int",
            "object",
            "none",
            "false",
            "zero",
            "empty-string",
            "empty-list",
            "bad-bool",
        ],
    )
    @pytest.mark.parametrize("execution_mode", ["serial", "parallel", "structured"])
    def test_non_bool_truthy_return_fails_closed(
        self, decision, execution_mode, caplog
    ):
        """Every dispatch path denies non-True decisions before tool side effects."""
        engine = (
            _make_engine_multi_tool()
            if execution_mode == "parallel"
            else _make_engine_with_tool_call()
        )
        if execution_mode == "structured":
            engine.generate.side_effect = [
                {
                    "content": (
                        "THOUGHT: Calculate.\nTOOL: calculator\n"
                        'INPUT: {"expression":"2+2"}'
                    )
                },
                {"content": "FINAL_ANSWER: Blocked."},
            ]
        tools = [_CalculatorStub(), _ThinkStub()]
        for tool in tools:
            tool.execute = MagicMock(wraps=tool.execute)
        agent = OrchestratorAgent(
            engine,
            "test-model",
            tools=tools,
            mode="structured" if execution_mode == "structured" else "function_calling",
            parallel_tools=execution_mode == "parallel",
            before_tool_call=lambda name, args: decision,
        )

        result = agent.run("What is 2+2?")

        assert len(result.tool_results) == (2 if execution_mode == "parallel" else 1)
        assert all(
            not tr.success and "[Governance]" in tr.content
            for tr in result.tool_results
        )
        for tool in tools:
            tool.execute.assert_not_called()
        assert ("hook returned non-bool" in caplog.text) == (type(decision) is not bool)


class TestOrchestratorLoopGuardPerRun:
    """A server reuses one agent for many requests; loop detection must not
    carry identical tool calls over from earlier, unrelated runs."""

    def test_same_tool_call_allowed_across_separate_runs(self):
        tool_turn = {
            "content": "",
            "tool_calls": [
                {
                    "id": "call_1",
                    "name": "calculator",
                    "arguments": '{"expression":"2+2"}',
                }
            ],
            "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
            "model": "test-model",
            "finish_reason": "tool_calls",
        }
        final_turn = {
            "content": "The answer is 4.",
            "usage": {"prompt_tokens": 15, "completion_tokens": 5, "total_tokens": 20},
            "model": "test-model",
            "finish_reason": "stop",
        }
        runs = 5  # more than LoopGuardConfig.max_identical_calls (3)
        engine = MagicMock()
        engine.engine_id = "mock"
        engine.generate.side_effect = [tool_turn, final_turn] * runs
        agent = OrchestratorAgent(engine, "test-model", tools=[_CalculatorStub()])
        assert agent._loop_guard is not None

        for _ in range(runs):
            result = agent.run("What is 2+2?")
            assert result.tool_results[0].success is True
            assert result.tool_results[0].content == "4"


class _DesktopContextProbe(BaseTool):
    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name="desktop_context_probe",
            description=(
                "Reports whether the active desktop request context is present."
            ),
            parameters={"type": "object", "properties": {}},
        )

    def execute(self, **params) -> ToolResult:
        return ToolResult(
            tool_name=self.spec.name,
            content=(
                "present"
                if get_current_desktop_action_session() is _CONTEXT_MARKER
                else "missing"
            ),
            success=True,
        )


_CONTEXT_MARKER = object()


def test_parallel_tool_calls_preserve_chat_scoped_contextvars():
    engine = MagicMock()
    engine.engine_id = "mock"
    engine.generate.side_effect = [
        {
            "content": "",
            "tool_calls": [
                {"id": "call_1", "name": "desktop_context_probe", "arguments": "{}"},
                {"id": "call_2", "name": "desktop_context_probe", "arguments": "{}"},
            ],
            "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
            "model": "test-model",
            "finish_reason": "tool_calls",
        },
        {
            "content": "Done.",
            "usage": {"prompt_tokens": 10, "completion_tokens": 3, "total_tokens": 13},
            "model": "test-model",
            "finish_reason": "stop",
        },
    ]
    agent = OrchestratorAgent(
        engine,
        "test-model",
        tools=[_DesktopContextProbe()],
        parallel_tools=True,
    )
    token = set_current_desktop_action_session(_CONTEXT_MARKER)
    try:
        result = agent.run("Run both probes.")
    finally:
        reset_current_desktop_action_session(token)

    assert result.content == "Done."
    assert len(result.tool_results) == 2
    assert [item.content for item in result.tool_results] == ["present", "present"]


def test_native_desktop_workflow_uses_results_between_model_turns():
    executed = []

    class FakeDesktopSession:
        def request(self, action, parameters, **kwargs):
            executed.append((action, dict(parameters), dict(kwargs)))
            results = {
                "launch_application": {"launched": "notepad"},
                "list_windows": [
                    {
                        "handle": 314,
                        "title": "Notepad",
                        "left": 100,
                        "top": 80,
                        "right": 900,
                        "bottom": 700,
                    }
                ],
                "activate_window": {"activated": True},
                "type_text": None,
            }
            return {
                "approved": True,
                "success": True,
                "result": results[action],
                "error": "",
            }

    engine = MagicMock()
    engine.engine_id = "mock"
    engine.generate.side_effect = [
        {
            "content": "",
            "tool_calls": [
                {
                    "id": "launch_notepad",
                    "name": "desktop_action",
                    "arguments": (
                        '{"operation":"launch_application",'
                        '"parameters":{"identifier":"notepad"}}'
                    ),
                }
            ],
            "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
            "model": "test-model",
            "finish_reason": "tool_calls",
        },
        {
            "content": "",
            "tool_calls": [
                {
                    "id": "find_notepad",
                    "name": "desktop_action",
                    "arguments": ('{"operation":"list_windows","parameters":{}}'),
                }
            ],
            "usage": {"prompt_tokens": 8, "completion_tokens": 3, "total_tokens": 11},
            "model": "test-model",
            "finish_reason": "tool_calls",
        },
        {
            "content": "",
            "tool_calls": [
                {
                    "id": "focus_notepad",
                    "name": "desktop_action",
                    "arguments": (
                        '{"operation":"activate_window",'
                        '"parameters":{"window_handle":314}}'
                    ),
                }
            ],
            "usage": {"prompt_tokens": 10, "completion_tokens": 3, "total_tokens": 13},
            "model": "test-model",
            "finish_reason": "tool_calls",
        },
        {
            "content": "",
            "tool_calls": [
                {
                    "id": "type_note",
                    "name": "desktop_action",
                    "arguments": (
                        '{"operation":"type_text",'
                        '"parameters":{"window_handle":314,'
                        '"text":"Drafted with Jarvis"}}'
                    ),
                }
            ],
            "usage": {"prompt_tokens": 12, "completion_tokens": 3, "total_tokens": 15},
            "model": "test-model",
            "finish_reason": "tool_calls",
        },
        {
            "content": "Notepad is open and the text was entered.",
            "usage": {"prompt_tokens": 16, "completion_tokens": 8, "total_tokens": 24},
            "model": "test-model",
            "finish_reason": "stop",
        },
    ]

    agent = OrchestratorAgent(
        engine,
        "test-model",
        tools=[DesktopActionTool()],
        parallel_tools=True,
    )
    session = FakeDesktopSession()
    token = set_current_desktop_action_session(session)
    try:
        result = agent.run("Open Notepad and enter a short note.")
    finally:
        reset_current_desktop_action_session(token)

    assert result.content == "Notepad is open and the text was entered."
    assert result.turns == 5
    assert len(result.tool_results) == 4
    assert all(item.success for item in result.tool_results)
    assert [item[0] for item in executed] == [
        "launch_application",
        "list_windows",
        "activate_window",
        "type_text",
    ]
    assert executed[2][1] == {"window_handle": 314}
    assert executed[3][1] == {
        "window_handle": 314,
        "text": "Drafted with Jarvis",
    }
    assert executed[1][2]["requires_confirmation"] is False
    assert all(executed[index][2]["requires_confirmation"] for index in (0, 2, 3))

    third_turn_messages = engine.generate.call_args_list[2].args[0]
    assert any(
        message.role == Role.TOOL and "314" in message.content
        for message in third_turn_messages
    )


def test_native_desktop_workflow_targets_two_applications_in_one_task():
    executed = []
    window_list_calls = 0

    notepad_window = {
        "handle": 314,
        "title": "Notepad",
        "is_foreground": False,
        "left": 100,
        "top": 80,
        "right": 900,
        "bottom": 700,
    }
    calculator_window = {
        "handle": 628,
        "title": "Calculator",
        "is_foreground": False,
        "left": 920,
        "top": 80,
        "right": 1320,
        "bottom": 600,
    }

    class FakeDesktopSession:
        def request(self, action, parameters, **kwargs):
            nonlocal window_list_calls
            executed.append((action, dict(parameters), dict(kwargs)))
            if action == "list_windows":
                window_list_calls += 1
                windows = (
                    [notepad_window]
                    if window_list_calls == 1
                    else [notepad_window, calculator_window]
                )
                result = windows
            elif action == "launch_application":
                result = {"launched": parameters["identifier"]}
            elif action == "activate_window":
                result = {"activated_window": parameters["window_handle"]}
            elif action == "type_text":
                result = {
                    "window_handle": parameters["window_handle"],
                    "characters": len(parameters["text"]),
                }
            else:
                raise AssertionError(f"Unexpected desktop action: {action}")
            return {
                "approved": True,
                "success": True,
                "result": result,
                "error": "",
            }

    def tool_turn(call_id, operation, parameters):
        arguments = json.dumps({"operation": operation, "parameters": parameters})
        return {
            "content": "",
            "tool_calls": [
                {
                    "id": call_id,
                    "name": "desktop_action",
                    "arguments": arguments,
                }
            ],
            "usage": {
                "prompt_tokens": 5,
                "completion_tokens": 3,
                "total_tokens": 8,
            },
            "model": "test-model",
            "finish_reason": "tool_calls",
        }

    engine = MagicMock()
    engine.engine_id = "mock"
    responses = [
        tool_turn("launch_notepad", "launch_application", {"identifier": "notepad"}),
        tool_turn("find_notepad", "list_windows", {}),
        tool_turn("focus_notepad", "activate_window", {"window_handle": 314}),
        tool_turn(
            "type_notepad",
            "type_text",
            {"window_handle": 314, "text": "Draft for Notepad"},
        ),
        tool_turn("launch_calculator", "launch_application", {"identifier": "calc"}),
        tool_turn("find_calculator", "list_windows", {}),
        tool_turn("focus_calculator", "activate_window", {"window_handle": 628}),
        tool_turn(
            "type_calculator",
            "type_text",
            {"window_handle": 628, "text": "42"},
        ),
        {
            "content": "The Notepad draft and Calculator entry are complete.",
            "usage": {
                "prompt_tokens": 40,
                "completion_tokens": 9,
                "total_tokens": 49,
            },
            "model": "test-model",
            "finish_reason": "stop",
        },
    ]
    observed_turn_messages = []

    def generate(messages, **kwargs):
        observed_turn_messages.append(list(messages))
        return responses.pop(0)

    engine.generate.side_effect = generate
    agent = OrchestratorAgent(
        engine,
        "test-model",
        tools=[DesktopActionTool()],
        parallel_tools=True,
    )
    session = FakeDesktopSession()
    token = set_current_desktop_action_session(session)
    try:
        result = agent.run("Open Notepad, draft a note, then enter 42 in Calculator.")
    finally:
        reset_current_desktop_action_session(token)

    assert result.content == "The Notepad draft and Calculator entry are complete."
    assert result.turns == 9
    failed_results = [
        (index, item.content)
        for index, item in enumerate(result.tool_results)
        if not item.success
    ]
    assert not failed_results, failed_results
    assert [item[0] for item in executed] == [
        "launch_application",
        "list_windows",
        "activate_window",
        "type_text",
        "launch_application",
        "list_windows",
        "activate_window",
        "type_text",
    ]
    assert executed[3][1] == {
        "window_handle": 314,
        "text": "Draft for Notepad",
    }
    assert executed[7][1] == {"window_handle": 628, "text": "42"}
    assert executed[1][2]["requires_confirmation"] is False
    assert executed[5][2]["requires_confirmation"] is False
    assert all(
        executed[index][2]["requires_confirmation"] for index in (0, 2, 3, 4, 6, 7)
    )

    notepad_selection_turn = observed_turn_messages[2]
    calculator_selection_turn = observed_turn_messages[6]
    assert any(
        message.role == Role.TOOL and "Notepad" in message.content
        for message in notepad_selection_turn
    )
    assert any(
        message.role == Role.TOOL
        and "Calculator" in message.content
        and "628" in message.content
        for message in calculator_selection_turn
    )


def test_native_task_replans_after_application_launch_fails():
    executed = []
    calculator_window = {
        "handle": 628,
        "title": "Calculator",
        "is_foreground": False,
        "left": 920,
        "top": 80,
        "right": 1320,
        "bottom": 600,
    }

    class FakeDesktopSession:
        def request(self, action, parameters, **kwargs):
            executed.append((action, dict(parameters), dict(kwargs)))
            if action == "launch_application":
                if parameters["identifier"] == "notepad":
                    return {
                        "approved": True,
                        "success": False,
                        "result": None,
                        "error": "Application not found: notepad",
                    }
                result = {"launched": parameters["identifier"]}
            elif action == "list_windows":
                result = [calculator_window]
            elif action == "activate_window":
                result = {"activated_window": parameters["window_handle"]}
            elif action == "type_text":
                result = {
                    "window_handle": parameters["window_handle"],
                    "characters": len(parameters["text"]),
                }
            else:
                raise AssertionError(f"Unexpected desktop action: {action}")
            return {
                "approved": True,
                "success": True,
                "result": result,
                "error": "",
            }

    def tool_turn(call_id, operation, parameters):
        arguments = json.dumps({"operation": operation, "parameters": parameters})
        return {
            "content": "",
            "tool_calls": [
                {
                    "id": call_id,
                    "name": "desktop_action",
                    "arguments": arguments,
                }
            ],
            "usage": {
                "prompt_tokens": 5,
                "completion_tokens": 3,
                "total_tokens": 8,
            },
            "model": "test-model",
            "finish_reason": "tool_calls",
        }

    engine = MagicMock()
    engine.engine_id = "mock"
    responses = [
        tool_turn(
            "launch_notepad",
            "launch_application",
            {"identifier": "notepad"},
        ),
        tool_turn(
            "launch_calculator",
            "launch_application",
            {"identifier": "calc"},
        ),
        tool_turn("find_calculator", "list_windows", {}),
        tool_turn(
            "focus_calculator",
            "activate_window",
            {"window_handle": 628},
        ),
        tool_turn(
            "enter_calculator_value",
            "type_text",
            {"window_handle": 628, "text": "42"},
        ),
        {
            "content": "Notepad was unavailable, so I used Calculator instead.",
            "usage": {
                "prompt_tokens": 30,
                "completion_tokens": 8,
                "total_tokens": 38,
            },
            "model": "test-model",
            "finish_reason": "stop",
        },
    ]
    observed_turn_messages = []

    def generate(messages, **kwargs):
        observed_turn_messages.append(list(messages))
        return responses.pop(0)

    engine.generate.side_effect = generate
    agent = OrchestratorAgent(
        engine,
        "test-model",
        tools=[DesktopActionTool()],
        parallel_tools=True,
    )
    session = FakeDesktopSession()
    token = set_current_desktop_action_session(session)
    try:
        result = agent.run("Open Notepad, or use Calculator if Notepad is unavailable.")
    finally:
        reset_current_desktop_action_session(token)

    assert result.content == (
        "Notepad was unavailable, so I used Calculator instead."
    )
    assert result.turns == 6
    assert not result.tool_results[0].success
    assert "Application not found" in result.tool_results[0].content
    assert all(item.success for item in result.tool_results[1:])
    assert [action for action, _, _ in executed] == [
        "launch_application",
        "launch_application",
        "list_windows",
        "activate_window",
        "type_text",
    ]
    assert executed[4][1] == {"window_handle": 628, "text": "42"}
    assert any(
        message.role == Role.TOOL and "Application not found" in message.content
        for message in observed_turn_messages[1]
    )
