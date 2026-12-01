#!/usr/bin/env python3
"""Convert the supplied weekly rosters from Parquet to CSV for the Node importer.

Run in a throwaway environment so the application runtime never gains a Parquet dependency:

    uv run --no-project --with pyarrow python scripts/parquet_to_csv.py \
        --input '<handoff>/private-data' --output '<handoff>/.staging/roster-csv'

Only the columns the roster importer uses are written, so the staged CSVs stay small. The source
Parquet files are never modified.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import pyarrow.parquet as pq

COLUMNS = [
    "gsis_id", "week", "team", "pfr_id", "full_name", "position", "depth_chart_position",
    "jersey_number", "status", "game_type", "college", "entry_year", "rookie_year",
    "years_exp", "draft_club", "draft_number",
]


def convert_one(src: Path, dst: Path) -> tuple[int, int]:
    table = pq.read_table(src)
    present = [c for c in COLUMNS if c in table.schema.names]
    table = table.select(present)
    dst.parent.mkdir(parents=True, exist_ok=True)
    import csv

    with dst.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(present)
        rows = table.to_pylist()
        for row in rows:
            writer.writerow(["" if row.get(c) is None else row.get(c) for c in present])
    return table.num_rows, len(present)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="directory holding roster_weekly_YYYY.parquet")
    parser.add_argument("--output", required=True, help="directory to write roster_weekly_YYYY.csv")
    args = parser.parse_args()

    src_dir, out_dir = Path(args.input), Path(args.output)
    files = sorted(src_dir.glob("roster_weekly_*.parquet"))
    if not files:
        raise SystemExit(f"no roster_weekly_*.parquet files found in {src_dir}")
    for src in files:
        dst = out_dir / f"{src.stem}.csv"
        rows, cols = convert_one(src, dst)
        print(f"{src.name} -> {dst.name}: {rows} rows, {cols} columns")


if __name__ == "__main__":
    main()
