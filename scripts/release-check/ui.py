"""Operate a Linux app through its accessibility tree, by the words on screen.

Usage: ui.py read PROCESS | ui.py press PROCESS BUTTON
"""
import sys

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


def main(command, process, *rest):
    apps = [app for app in walk_desktop() if (app.get_name() or "").lower() == process.lower()]
    nodes = [node for app in apps for node in walk(app)]
    if command == "read":
        print("\n".join(sorted({line.strip() for node in nodes for line in text(node) if line.strip()})))
    elif command == "press":
        for node in nodes:
            if node.get_role() == Atspi.Role.PUSH_BUTTON and rest[0] in text(node):
                node.get_action_iface().do_action(0)
                print(f"pressed {rest[0]}")
                return
        sys.exit(f'{process} shows no "{rest[0]}" button')


def walk_desktop():
    desktop = Atspi.get_desktop(0)
    return [app for app in (desktop.get_child_at_index(i) for i in range(desktop.get_child_count())) if app]


if __name__ == "__main__":
    main(*sys.argv[1:])
