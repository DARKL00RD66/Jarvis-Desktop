"""Tests for the typed desktop-control agent tool."""

from __future__ import annotations

from openjarvis.core.types import ToolCall, ToolResult
from openjarvis.server.desktop_action_bridge import (
    get_current_desktop_action_session,
    reset_current_desktop_action_session,
    set_current_desktop_action_session,
)
from openjarvis.tools._stubs import BaseTool, ToolExecutor, ToolSpec
from openjarvis.tools.desktop_control import (
    DesktopActionTool,
    _action_summary,
    _validate_parameters,
)


def test_desktop_tool_description_requires_one_action_per_model_turn():
    description = DesktopActionTool().spec.description
    assert "Use only one desktop_action tool call per model response." in description
    assert (
        "Wait for its returned result before requesting the next operation."
        in description
    )
    assert (
        "Inspect each result and revise the remaining plan when needed." in description
    )
    assert (
        "If an action fails, is declined or is cancelled, do not claim completion "
        "or continue as if it succeeded;" in description
    )


def test_action_schema_requires_exact_operation_parameters():
    params, confirmation = _validate_parameters(
        "write_text_file",
        {
            "path": "C:\\Temp\\note.txt",
            "content": "",
        },
    )
    assert params["overwrite"] is False
    assert confirmation is True

    try:
        _validate_parameters(
            "delete_file", {"path": "C:\\Temp\\a.txt", "recursive": True}
        )
    except ValueError as exc:
        assert "Unexpected parameter" in str(exc)
    else:
        raise AssertionError("unknown parameters must be rejected")


def test_text_and_pointer_input_require_an_explicit_window_scope():
    text_params, text_confirmation = _validate_parameters(
        "type_text",
        {"window_handle": 314, "text": "Hello"},
    )
    assert text_params == {"window_handle": 314, "text": "Hello"}
    assert text_confirmation is True

    for operation, parameters in (
        ("type_text", {"text": "Hello"}),
        ("move_pointer", {"x": 10, "y": 10}),
        ("click_pointer", {"x": 10, "y": 10}),
    ):
        try:
            _validate_parameters(operation, parameters)
        except ValueError as exc:
            assert "Missing parameter" in str(exc)
            assert "window_handle" in str(exc)
        else:
            raise AssertionError(f"{operation} must require a target window")

    pointer_params, pointer_confirmation = _validate_parameters(
        "click_pointer",
        {"window_handle": 314, "x": 250, "y": 120},
    )
    assert pointer_params["window_handle"] == 314
    assert pointer_confirmation is True


def test_button_activation_is_limited_to_standard_button_controls():
    base = {
        "window_handle": 100,
        "element_index": 0,
        "expected_name": "Save",
        "expected_automation_id": "",
        "expected_control_type": 50000,
    }
    _, confirmation = _validate_parameters("invoke_button", base)
    assert confirmation is True

    invalid = {**base, "expected_control_type": 50001}
    try:
        _validate_parameters("invoke_button", invalid)
    except ValueError as exc:
        assert "standard Button" in str(exc)
    else:
        raise AssertionError("non-button controls must not be invoked")


def test_desktop_tool_uses_current_chat_session_and_returns_result():
    class FakeSession:
        def __init__(self):
            self.received = None

        def request(self, action, parameters, **kwargs):
            self.received = (action, parameters, kwargs)
            return {
                "approved": True,
                "success": True,
                "result": [{"title": "Notepad"}],
                "error": "",
            }

    session = FakeSession()
    token = set_current_desktop_action_session(session)
    try:
        result = DesktopActionTool().execute(
            operation="list_windows",
            parameters={},
        )
    finally:
        reset_current_desktop_action_session(token)

    assert result.success is True
    assert result.content == '[{"title": "Notepad"}]'
    assert session.received[0] == "list_windows"
    assert session.received[1] == {}
    assert session.received[2]["requires_confirmation"] is False


def test_tool_executor_propagates_request_context_to_worker_thread():
    marker = object()

    class ContextProbeTool(BaseTool):
        @property
        def spec(self):
            return ToolSpec(
                name="context_probe",
                description="Returns whether the caller context reached this worker.",
                parameters={"type": "object", "properties": {}},
                timeout_seconds=2,
            )

        def execute(self, **params):
            return ToolResult(
                tool_name=self.spec.name,
                content=(
                    "present"
                    if get_current_desktop_action_session() is marker
                    else "missing"
                ),
                success=True,
            )

    token = set_current_desktop_action_session(marker)
    try:
        result = ToolExecutor([ContextProbeTool()]).execute(
            ToolCall(id="call-1", name="context_probe", arguments="{}")
        )
    finally:
        reset_current_desktop_action_session(token)

    assert result.success is True
    assert result.content == "present"


def test_desktop_action_tool_fails_closed_without_active_chat_session():
    token = set_current_desktop_action_session(None)
    try:
        result = DesktopActionTool().execute(
            operation="list_windows",
            parameters={},
        )
    finally:
        reset_current_desktop_action_session(token)

    assert result.success is False
    assert "active Jarvis desktop chat stream" in result.content


def test_reading_local_content_requires_user_approval():
    _, inspect_requires_confirmation = _validate_parameters(
        "inspect_window",
        {"window_handle": 123},
    )
    _, read_requires_confirmation = _validate_parameters(
        "read_text_file",
        {"path": "C:\\Temp\\private.txt"},
    )
    _, listing_requires_confirmation = _validate_parameters(
        "list_directory",
        {"path": "C:\\Temp"},
    )

    assert inspect_requires_confirmation is True
    assert read_requires_confirmation is True
    assert listing_requires_confirmation is False


def test_text_and_pointer_summaries_name_the_target_window():
    assert "window 314" in _action_summary(
        "type_text",
        {"window_handle": 314, "text": "Hello"},
    )
    assert "inside window 314" in _action_summary(
        "move_pointer",
        {"window_handle": 314, "x": 20, "y": 30},
    )
    assert "inside window 314" in _action_summary(
        "click_pointer",
        {"window_handle": 314, "x": 20, "y": 30},
    )


def test_copy_summary_warns_that_existing_destination_is_replaced():
    summary = _action_summary(
        "copy_file",
        {
            "source": "C:\\Temp\\source.txt",
            "destination": "C:\\Temp\\target.txt",
        },
    )
    assert "replace the destination if it already exists" in summary


def test_set_edit_value_requires_confirmation_and_standard_edit_target():
    base = {
        "window_handle": 314,
        "element_index": 2,
        "expected_name": "Search",
        "expected_automation_id": "searchBox",
        "expected_control_type": 50004,
        "value": "Jarvis",
    }
    cleaned, confirmation = _validate_parameters("set_edit_value", base)
    assert cleaned == base
    assert confirmation is True
    assert "Set field" in _action_summary("set_edit_value", base)

    invalid_values = (
        {**base, "expected_control_type": 50000},
        {**base, "value": ""},
        {**base, "value": "bad\\nvalue"},
        {**base, "value": "x" * 1001},
        {**base, "expected_name": "", "expected_automation_id": ""},
    )
    for invalid in invalid_values:
        try:
            _validate_parameters("set_edit_value", invalid)
        except ValueError:
            pass
        else:
            raise AssertionError("invalid edit-value target or value must be rejected")


def test_every_desktop_mutation_requires_explicit_user_confirmation():
    confirmed_operations = {
        "inspect_window": {"window_handle": 1},
        "activate_window": {"window_handle": 1},
        "launch_application": {"identifier": "notepad"},
        "read_text_file": {"path": "C:\\\\Temp\\\\note.txt"},
        "create_directory": {"path": "C:\\\\Temp\\\\new-folder"},
        "write_text_file": {"path": "C:\\\\Temp\\\\note.txt", "content": "hello"},
        "copy_file": {
            "source": "C:\\\\Temp\\\\source.txt",
            "destination": "C:\\\\Temp\\\\copy.txt",
        },
        "move_file": {
            "source": "C:\\\\Temp\\\\source.txt",
            "destination": "C:\\\\Temp\\\\moved.txt",
        },
        "delete_file": {"path": "C:\\\\Temp\\\\note.txt"},
        "delete_empty_directory": {"path": "C:\\\\Temp\\\\empty"},
        "focus_element": {
            "window_handle": 1,
            "element_index": 0,
            "expected_name": "Search",
            "expected_automation_id": "",
            "expected_control_type": 50004,
        },
        "invoke_button": {
            "window_handle": 1,
            "element_index": 0,
            "expected_name": "Save",
            "expected_automation_id": "",
            "expected_control_type": 50000,
        },
        "set_edit_value": {
            "window_handle": 1,
            "element_index": 0,
            "expected_name": "Search",
            "expected_automation_id": "",
            "expected_control_type": 50004,
            "value": "Jarvis",
        },
        "type_text": {"window_handle": 1, "text": "Jarvis"},
        "move_pointer": {"window_handle": 1, "x": 10, "y": 10},
        "click_pointer": {"window_handle": 1, "x": 10, "y": 10},
    }

    for operation, parameters in confirmed_operations.items():
        _, requires_confirmation = _validate_parameters(operation, parameters)
        assert requires_confirmation is True, (
            f"{operation} must require explicit user confirmation"
        )

    for operation, parameters in (
        ("list_windows", {}),
        ("foreground_window", {}),
        ("list_directory", {"path": "C:\\\\Temp"}),
    ):
        _, requires_confirmation = _validate_parameters(operation, parameters)
        assert requires_confirmation is False, (
            f"{operation} should remain a non-mutating inventory operation"
        )
