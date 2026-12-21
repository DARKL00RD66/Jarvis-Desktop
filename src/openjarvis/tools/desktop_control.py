"""Typed desktop-control tool exposed only by the Windows desktop host."""

from __future__ import annotations  # noqa: I001

import json
from typing import Any

from openjarvis.tools._stubs import BaseTool, ToolResult, ToolSpec


_ACTION_RULES: dict[str, tuple[set[str], set[str], bool]] = {
    # operation: (required fields, allowed fields, confirmation required)
    "list_windows": (set(), set(), False),
    "foreground_window": (set(), set(), False),
    "inspect_window": ({"window_handle"}, {"window_handle"}, True),
    "activate_window": ({"window_handle"}, {"window_handle"}, True),
    "launch_application": ({"identifier"}, {"identifier"}, True),
    "list_directory": ({"path"}, {"path"}, False),
    "read_text_file": ({"path"}, {"path"}, True),
    "create_directory": ({"path"}, {"path"}, True),
    "write_text_file": (
        {"path", "content"},
        {"path", "content", "overwrite"},
        True,
    ),
    "copy_file": ({"source", "destination"}, {"source", "destination"}, True),
    "move_file": ({"source", "destination"}, {"source", "destination"}, True),
    "delete_file": ({"path"}, {"path"}, True),
    "delete_empty_directory": ({"path"}, {"path"}, True),
    "focus_element": (
        {
            "window_handle",
            "element_index",
            "expected_name",
            "expected_automation_id",
            "expected_control_type",
        },
        {
            "window_handle",
            "element_index",
            "expected_name",
            "expected_automation_id",
            "expected_control_type",
        },
        True,
    ),
    "invoke_button": (
        {
            "window_handle",
            "element_index",
            "expected_name",
            "expected_automation_id",
            "expected_control_type",
        },
        {
            "window_handle",
            "element_index",
            "expected_name",
            "expected_automation_id",
            "expected_control_type",
        },
        True,
    ),
    "set_edit_value": (
        {
            "window_handle",
            "element_index",
            "expected_name",
            "expected_automation_id",
            "expected_control_type",
            "value",
        },
        {
            "window_handle",
            "element_index",
            "expected_name",
            "expected_automation_id",
            "expected_control_type",
            "value",
        },
        True,
    ),
    "type_text": ({"window_handle", "text"}, {"window_handle", "text"}, True),
    "move_pointer": ({"window_handle", "x", "y"}, {"window_handle", "x", "y"}, True),
    "click_pointer": ({"window_handle", "x", "y"}, {"window_handle", "x", "y"}, True),
}

_INTEGER_FIELDS = {
    "window_handle",
    "element_index",
    "expected_control_type",
    "x",
    "y",
}
_STRING_LIMITS = {
    "identifier": 1024,
    "path": 4096,
    "source": 4096,
    "destination": 4096,
    "content": 1_048_576,
    "text": 1000,
    "value": 1000,
    "expected_name": 1024,
    "expected_automation_id": 1024,
}


def _validate_parameters(
    operation: str, parameters: Any
) -> tuple[dict[str, Any], bool]:
    rule = _ACTION_RULES.get(operation)
    if rule is None:
        raise ValueError("Unsupported desktop operation.")
    if not isinstance(parameters, dict):
        raise ValueError("The parameters field must be an object.")

    required, allowed, needs_confirmation = rule
    unknown = set(parameters) - allowed
    missing = required - set(parameters)
    if unknown:
        raise ValueError(f"Unexpected parameter(s): {', '.join(sorted(unknown))}.")
    if missing:
        raise ValueError(f"Missing parameter(s): {', '.join(sorted(missing))}.")

    cleaned = dict(parameters)
    for key, value in cleaned.items():
        if key in _INTEGER_FIELDS:
            if type(value) is not int:
                raise ValueError(f"'{key}' must be an integer.")
            minimum = None
            if key == "window_handle":
                minimum = 1
            elif key == "element_index":
                minimum = 0
            if minimum is not None and value < minimum:
                raise ValueError(f"'{key}' is outside the allowed range.")
            if key == "expected_control_type" and value <= 0:
                raise ValueError("'expected_control_type' must be positive.")
            continue
        if key == "overwrite":
            if type(value) is not bool:
                raise ValueError("'overwrite' must be true or false.")
            continue
        if key in _STRING_LIMITS:
            allow_empty = key in {"content", "expected_name", "expected_automation_id"}
            if (
                not isinstance(value, str)
                or (not value and not allow_empty)
                or len(value) > _STRING_LIMITS[key]
            ):
                raise ValueError(f"'{key}' must be a string within its size limit.")
            if "\x00" in value:
                raise ValueError(f"'{key}' cannot contain a NUL character.")
            if key == "text" and any(
                ord(char) < 32 or ord(char) == 127 for char in value
            ):
                raise ValueError("'text' cannot contain control characters.")

    if operation in {"focus_element", "invoke_button", "set_edit_value"}:
        if not cleaned["expected_name"] and not cleaned["expected_automation_id"]:
            raise ValueError("A control name or automation ID is required.")
        if operation == "invoke_button" and cleaned["expected_control_type"] != 50000:
            raise ValueError("Only a standard Button control can be invoked.")
        if operation == "set_edit_value" and cleaned["expected_control_type"] != 50004:
            raise ValueError("Only a standard Edit control can receive a value.")
        if operation == "set_edit_value" and (
            not cleaned["value"]
            or any(ord(char) < 32 or ord(char) == 127 for char in cleaned["value"])
            or any(marker in cleaned["value"] for marker in ("\\\\n", "\\\\r", "\\\\t"))
        ):
            raise ValueError("'value' must contain printable text.")

    if operation == "write_text_file":
        overwrite = cleaned.get("overwrite", False)
        if type(overwrite) is not bool:
            raise ValueError("'overwrite' must be true or false.")
        cleaned["overwrite"] = overwrite

    if operation == "type_text" and not 1 <= len(cleaned["text"]) <= 1000:
        raise ValueError("'text' must contain between 1 and 1000 characters.")

    return cleaned, needs_confirmation


def _action_summary(operation: str, parameters: dict[str, Any]) -> str:
    control_name = parameters.get("expected_name") or parameters.get(
        "expected_automation_id"
    )
    labels = {
        "list_windows": lambda: "List visible desktop windows",
        "foreground_window": lambda: "Read the foreground desktop window",
        "inspect_window": lambda: (
            f"Inspect UI controls in window {parameters['window_handle']}"
        ),
        "activate_window": lambda: f"Switch to window {parameters['window_handle']}",
        "launch_application": lambda: f"Launch application {parameters['identifier']}",
        "list_directory": lambda: (
            f"Share file and folder names from {parameters['path']} "
            "with the active AI conversation"
        ),
        "read_text_file": lambda: (
            f"Read {parameters['path']} and share its contents with "
            "the active AI conversation"
        ),
        "create_directory": lambda: f"Create folder {parameters['path']}",
        "write_text_file": lambda: (
            f"{'Overwrite' if parameters.get('overwrite') else 'Write'} "
            f"text file {parameters['path']}; content preview: "
            f"{parameters['content'][:140]!r}"
        ),
        "copy_file": lambda: (
            f"Copy {parameters['source']} to {parameters['destination']}; "
            "replace the destination if it already exists"
        ),
        "move_file": lambda: (
            f"Move {parameters['source']} to {parameters['destination']}"
        ),
        "delete_file": lambda: f"Delete file {parameters['path']}",
        "delete_empty_directory": lambda: f"Delete empty folder {parameters['path']}",
        "focus_element": lambda: (
            f"Focus '{control_name}' in window {parameters['window_handle']}"
        ),
        "invoke_button": lambda: (
            f"Activate button '{control_name}' in window {parameters['window_handle']}"
        ),
        "set_edit_value": lambda: (
            f"Set field '{control_name}' in window {parameters['window_handle']}: "
            f"{parameters['value'][:140]!r}"
        ),
        "type_text": lambda: (
            f"Type text into selected window {parameters['window_handle']}: "
            f"{parameters['text'][:140]!r}"
        ),
        "move_pointer": lambda: (
            f"Move the pointer to ({parameters['x']}, {parameters['y']}) "
            f"inside window {parameters['window_handle']}"
        ),
        "click_pointer": lambda: (
            f"Click once at ({parameters['x']}, {parameters['y']}) "
            f"inside window {parameters['window_handle']}"
        ),
    }
    return labels[operation]()[:500]


class DesktopActionTool(BaseTool):
    """Send one bounded native desktop operation to the active Tauri UI."""

    tool_id = "desktop_action"

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name="desktop_action",
            description=(
                "Perform exactly one native operation in the user's "
                "current Windows desktop. "
                "Supported operations and parameters: list_windows {} ; "
                "foreground_window {} ; "
                "inspect_window {window_handle} ; activate_window {window_handle} ; "
                "launch_application {identifier} ; list_directory {path} ; "
                "read_text_file {path} ; create_directory {path} ; "
                "write_text_file {path, content, overwrite?} ; "
                "copy_file {source, destination} ; "
                "move_file {source, destination} ; delete_file {path} ; "
                "delete_empty_directory {path} ; focus_element and invoke_button "
                "{window_handle, element_index, expected_name, expected_automation_id, "
                "expected_control_type} ; type_text {window_handle, text} ; "
                "move_pointer and click_pointer "
                "{window_handle, x, y}. These input operations fail closed "
                "unless the selected window is still foreground; pointer "
                "coordinates are absolute screen coordinates inside that "
                "window's bounds. Use the left, top, right and bottom values "
                "from list_windows to choose coordinates. For a control, provide "
                "an empty string for the "
                "unused name or automation "
                "ID; at least one must identify it. invoke_button "
                "accepts only standard Button "
                "controls (control type 50000). Inspecting window UI "
                "and reading file contents "
                "also require approval because they share local "
                "information with the active AI "
                "conversation. Low-sensitivity inventory reads do not "
                "require approval. Every "
                "operation that changes the desktop, types, clicks, "
                "launches, creates, moves, "
                "copies, writes or deletes pauses until the user "
                "approves it in the Jarvis UI. "
                "set_edit_value is limited to visible, enabled, non-password, "
                "writable standard Edit controls and requires approval. Use only "
                "one desktop_action tool call per model response. "
                "Wait for its returned result before requesting the next "
                "operation. Inspect each result and revise the remaining plan "
                "when needed. If an action fails, is declined or is cancelled, "
                "do not claim completion or continue as if it succeeded; "
                "explain the outcome or choose a safe recovery step. Never "
                "claim an operation succeeded unless the result says it did."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "operation": {
                        "type": "string",
                        "enum": sorted(_ACTION_RULES),
                    },
                    "parameters": {
                        "type": "object",
                        "description": "Arguments for the selected operation.",
                        "additionalProperties": True,
                    },
                },
                "required": ["operation", "parameters"],
                "additionalProperties": False,
            },
            category="desktop",
            timeout_seconds=135.0,
            metadata={"execution_surface": "tauri_windows_desktop"},
        )

    def execute(self, **params: Any) -> ToolResult:
        # Keep the tool layer independent of the server at import time.
        from openjarvis.server.desktop_action_bridge import (
            get_current_desktop_action_session,
        )

        operation = params.get("operation")
        try:
            if set(params) != {"operation", "parameters"}:
                raise ValueError("Expected only 'operation' and 'parameters'.")
            if not isinstance(operation, str):
                raise ValueError("'operation' must be a string.")
            arguments, needs_confirmation = _validate_parameters(
                operation,
                params["parameters"],
            )
            session = get_current_desktop_action_session()
            if session is None:
                raise RuntimeError(
                    "Native desktop actions are available only during an active "
                    "Jarvis desktop chat stream."
                )
            response = session.request(
                operation,
                arguments,
                summary=_action_summary(operation, arguments),
                requires_confirmation=needs_confirmation,
                timeout=120.0,
            )
            if not response.get("approved"):
                return ToolResult(
                    tool_name=self.spec.name,
                    content="The user declined or the desktop action session ended.",
                    success=False,
                )
            if not response.get("success"):
                reason = response.get("error") or "The native operation failed."
                return ToolResult(
                    tool_name=self.spec.name,
                    content=str(reason)[:4096],
                    success=False,
                )
            result = response.get("result")
            content = (
                "Completed successfully."
                if result is None
                else result
                if isinstance(result, str)
                else json.dumps(result, ensure_ascii=False, default=str)
            )
            return ToolResult(
                tool_name=self.spec.name,
                content=content,
                success=True,
            )
        except Exception as exc:
            return ToolResult(
                tool_name=self.spec.name,
                content=f"Desktop action failed: {exc}",
                success=False,
            )


__all__ = ["DesktopActionTool"]
