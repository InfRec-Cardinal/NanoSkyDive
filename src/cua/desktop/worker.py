"""One long-running process per desktop channel. Importing this module opens no device."""

import base64
import io
import json
import math
import sys


def focus_reader():
    if sys.platform == "darwin":
        import Quartz as q

        def front_window():
            flags = q.kCGWindowListOptionOnScreenOnly | q.kCGWindowListExcludeDesktopElements
            windows = q.CGWindowListCopyWindowInfo(flags, q.kCGNullWindowID)
            return next((int(w[q.kCGWindowNumber]) for w in windows if w[q.kCGWindowLayer] == 0), None)

        return front_window
    if sys.platform == "win32":
        import ctypes
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
        return ctypes.windll.user32.GetForegroundWindow

    from Xlib.display import Display
    display = Display()

    def focused_window():
        focus = display.get_input_focus().focus
        return getattr(focus, "id", focus)

    return focused_window


def capture(screen, mouse, focus, cache=None):
    from PIL import Image

    monitor = screen.primary_monitor
    width, height = monitor["width"], monitor["height"]
    focused, pointer = focus(), mouse.position
    shot = screen.grab(monitor)
    surface = dict(width=width, height=height, left=monitor["left"], top=monitor["top"],
                   focusedId=focused, pointer=pointer)
    # MSS owns a fresh bytearray per grab. Compare before scaling or encoding,
    # but always report the current pointer, focus and monitor origin.
    frame = (shot.size, width, height, shot.raw)
    if cache is not None and cache.get("frame") == frame:
        return dict(unchanged=True, **surface)
    image = Image.frombytes("RGB", shot.size, shot.raw, "raw", "BGRX")
    if image.size != (width, height):
        image = image.resize((width, height))
    data = io.BytesIO()
    image.save(data, "JPEG", quality=80)
    jpeg = base64.b64encode(data.getvalue()).decode()
    if cache is not None:
        cache["frame"] = frame
    return dict(jpeg=jpeg, **surface)


def key_code(part, keys):
    if len(part) == 1:
        return part
    aliases = {
        "control": "ctrl", "meta": "cmd", "command": "cmd", "escape": "esc",
        "pageup": "page_up", "pagedown": "page_down", "arrowup": "up",
        "arrowdown": "down", "arrowleft": "left", "arrowright": "right",
    }
    return getattr(keys, aliases.get(part.lower(), part.lower()))


def wheel(delta):
    # Desktop backends expose wheel steps instead of browser pixel distances.
    return int(math.copysign(max(1, round(abs(delta) / 100)), delta)) if delta else 0


def dispatch(request, mouse, keyboard, left_button, keys, focus):
    surface, action = request["surface"], request["action"]
    name, args = action["name"], action["arguments"]
    if focus() != surface["focusedId"]:
        return dict(committed=False, terminated=True, success=False, reason="focus-changed")
    if list(mouse.position) != surface["pointer"]:
        return dict(committed=False, terminated=True, success=False, reason="pointer-moved")

    if name in ("click", "move"):
        x, y = int(args["x"]), int(args["y"])
        if not (0 <= x < surface["width"] and 0 <= y < surface["height"]):
            return dict(committed=False, reason="outside-screen")
        mouse.position = surface["left"] + x, surface["top"] + y
        if name == "click":
            mouse.click(left_button)
    elif name == "scroll":
        mouse.scroll(wheel(args["dx"]), -wheel(args["dy"]))
    elif name == "type":
        keyboard.type(args["text"])
    elif name == "press":
        chord = [key_code(part, keys) for part in args["key"].split("+")]
        with keyboard.pressed(*chord[:-1]):
            keyboard.tap(chord[-1])
    else:
        raise ValueError(f"Unknown desktop action: {name}")
    return dict(committed=True)


def serve(handler):
    print(json.dumps({"event": "ready"}), flush=True)
    for line in sys.stdin:
        request = json.loads(line)
        try:
            result = handler(request)
        except Exception as exc:
            result = {"error": str(exc)}
        print(json.dumps(dict(id=request["id"], **result)), flush=True)


def main(mode):
    focus = focus_reader()
    from pynput import keyboard, mouse
    pointer = mouse.Controller()
    if mode == "screen":
        from mss import MSS
        with MSS() as screen:
            cache = {}
            serve(lambda _: capture(screen, pointer, focus, cache))
    elif mode == "input":
        keypad = keyboard.Controller()
        serve(lambda req: dispatch(req, pointer, keypad, mouse.Button.left, keyboard.Key, focus))


if __name__ == "__main__":
    main(sys.argv[1])
