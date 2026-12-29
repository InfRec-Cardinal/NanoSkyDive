"""Persistent local RedBird-2B ranker. The checkpoint supplies its own Python package."""
import base64
import io
import json
import sys
from contextlib import redirect_stdout
from pathlib import Path


def send(**fields):
    print(json.dumps(fields), file=sys.__stdout__, flush=True)


def run(root, device=None):
    sys.path.insert(0, str(root))
    from redbird import RedBird

    router = RedBird(root, device=device)
    send(event="ready", models=router.model_ids)
    for line in sys.stdin:
        request = json.loads(line)
        request_id = request.pop("id")
        try:
            frame = request.pop("frame", None)
            images = [io.BytesIO(base64.b64decode(frame))] if frame else []
            result = router.route(
                **request,
                images=images,
                input_modalities=["text", "image"] if images else ["text"],
            )
            send(id=request_id, **result)
        except Exception as exc:
            send(id=request_id, error=str(exc))


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        run(Path(sys.argv[1]).resolve(), *sys.argv[2:])
