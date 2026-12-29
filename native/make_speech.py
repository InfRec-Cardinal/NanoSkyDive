"""Prepare local mono PCM training examples with macOS speech synthesis."""

import argparse
import subprocess
from pathlib import Path


def synthesize(directory, voice, rate, word):
    path = directory / f"{voice}-{rate}-{word}.wav"
    if not path.exists():
        subprocess.run(
            [
                "say",
                "-v",
                voice,
                "-r",
                str(rate),
                "-o",
                str(path),
                "--file-format=WAVE",
                "--data-format=LEI16@16000",
                word,
            ],
            check=True,
        )
    return path


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("directory", type=Path)
    cli.add_argument("--rates", nargs="+", type=int, default=[145, 170, 195])
    cli.add_argument("--voices", nargs="+", default=["Samantha", "Karen", "Daniel", "Moira", "Tessa", "Fred"])
    args = cli.parse_args()
    args.directory.mkdir(exist_ok=True, parents=True)
    for voice in args.voices:
        for rate in args.rates:
            for word in ("red", "blue"):
                synthesize(args.directory, voice, rate, word)
