"""Persistent local RedB ranker. The checkpoint supplies its own Python package."""
import base64
import io
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from pathlib import Path


def send(**fields):
    print(json.dumps(fields), file=sys.__stdout__, flush=True)


def run(root, device=None):
    sys.path.insert(0, str(root))
    # The published checkpoint retains its original Python entry point.
    from redbird import RedBird as RedB

    router = RedB(root, device=device)
    active_id = scoring_id = None

    def check_current(*_):
        if scoring_id != active_id:
            raise InterruptedError("ranking superseded")

    # The released Qwen backbone has two stacks. Stop between blocks without
    # interrupting a running kernel or reloading the checkpoint for a new goal.
    if hasattr(router, "encoder"):
        model = router.encoder.get_base_model().model
        for block in (*model.visual.blocks, *model.language_model.layers):
            block.register_forward_pre_hook(check_current)

    def score(request):
        nonlocal scoring_id
        scoring_id = request.pop("id")
        try:
            check_current()
            frame = request.pop("frame", None)
            images = [io.BytesIO(base64.b64decode(frame))] if frame else []
            result = router.route(
                **request,
                images=images,
                input_modalities=["text", "image"] if images else ["text"],
            )
            send(id=scoring_id, **result)
        except Exception as exc:
            send(id=scoring_id, error=str(exc))

    # Read control messages even during inference. Only this one executor
    # thread ever calls the model, and it exits with the worker.
    with ThreadPoolExecutor(max_workers=1) as worker:
        send(event="ready", models=router.model_ids)
        for line in sys.stdin:
            message = json.loads(line)
            if "cancel" in message:
                if message["cancel"] == active_id:
                    active_id = None
            else:
                active_id = message["id"]
                worker.submit(score, message)


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        run(Path(sys.argv[1]).resolve(), *sys.argv[2:])
