"""Where things live. Raw data stays in .cache (gitignored); small derived files go to data/ and results/."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
RAW = CACHE / "raw"
GEO = CACHE / "geo"
DAYS = CACHE / "days"
MODEL = CACHE / "model"
DATA = ROOT / "data"
RESULTS = ROOT / "results"
