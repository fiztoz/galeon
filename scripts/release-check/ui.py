"""Operate a Linux app through its accessibility tree, by the words on screen.

  ui.py read PROCESS               print every visible text
  ui.py press PROCESS LABEL [all]  click the first button or checkbox with a label, or all
  ui.py fill PROCESS ID TEXT ...   type into text fields of a page, by HTML id
"""
import subprocess
import sys
import time

import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402


def walk(node):
    try:
        children = [node.get_child_at_index(i) for i in range(node.get_child_count())]
    except GLib.Error:
        return
    for child in filter(None, children):
        yield child
        yield from walk(child)


def text(node):
    try:
        content = node.get_text_iface()
        return {node.get_name() or "", Atspi.Text.get_text(content, 0, -1) if content else ""}
    except GLib.Error:
        return set()


def html_id(node):
    try:
        attributes = node.get_attributes() or {}
        return attributes.get("id") or attributes.get("html-id")
    except GLib.Error:
        return None


def main(command, process, *rest):
    apps = [app for app in walk_desktop() if (app.get_name() or "").lower() == process.lower()]
    nodes = [node for app in apps for node in walk(app)]
    if command == "read":
        print("\n".join(sorted({line.strip() for node in nodes for line in text(node) if line.strip()})))
    elif command == "press":
        found = [node for node in nodes
                 if node.get_role() in (Atspi.Role.PUSH_BUTTON, Atspi.Role.CHECK_BOX) and rest[0] in text(node)]
        if not found:
            sys.exit(f'{process} shows no "{rest[0]}" button')
        for node in found if "all" in rest[1:] else found[:1]:
            node.get_action_iface().do_action(0)
        print(f"pressed {rest[0]}")
    elif command == "fill":
        texts = dict(zip(rest[::2], rest[1::2]))
        for node in nodes:
            if texts and html_id(node) in texts:
                # WebKitGTK offers no way to set the text, so type it.
                node.get_component_iface().grab_focus()
                time.sleep(0.5)
                subprocess.run(["xdotool", "type", "--delay", "20", texts.pop(html_id(node))], check=True)
                time.sleep(0.5)
        if texts:
            sys.exit(f"{process} shows no field {', '.join(texts)}")
        print("filled")


def walk_desktop():
    desktop = Atspi.get_desktop(0)
    return [app for app in (desktop.get_child_at_index(i) for i in range(desktop.get_child_count())) if app]


if __name__ == "__main__":
    main(*sys.argv[1:])
