"""Rebuild the price snapshot that ships with the repo.

    python build_snapshot.py

Run it from a home connection, where Yahoo does not rate-limit. It downloads closing
prices since 2007 and company details for every supported ticker, and writes
data/prices.parquet and data/meta.json. The deployed app loads that snapshot on a cold
start and whenever Yahoo blocks a live refresh.

The exact-number tests in tests/test_quant.py are tied to the July 2026 snapshot and skip
themselves after a rebuild.
"""
import market_data as md


def main():
    old_closes, old_meta = md.read_cache(md.SNAPSHOT_DIR)
    md.CACHE.closes, md.CACHE.meta = old_closes, old_meta
    md.CACHE_DIR = md.SNAPSHOT_DIR
    print(f"Fetching {len(md.universe())} tickers from {md.HISTORY_START}. This takes a few minutes.")
    if not md.refresh_all():
        raise SystemExit("No price data came back. Check the connection and try again; "
                         "the existing snapshot is unchanged.")
    missing = [t for t in md.SP500_TOP200 if t not in md.CACHE.closes]
    print(f"Wrote data/ with prices to {md.as_of()}.")
    if missing:
        print(f"No data for {', '.join(missing)}: renamed or delisted, so hidden in the app.")


if __name__ == "__main__":
    main()
