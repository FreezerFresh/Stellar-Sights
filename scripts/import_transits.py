from datetime import datetime, timezone
from io import StringIO
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen
import json
import math
import sqlite3

import pandas as pd


# STEP 1: Project configuration

base_url = (
    "https://exoplanetarchive.ipac.caltech.edu/"
    "cgi-bin/TransitSearch/nph-transits-api"
)

data_dir = Path(__file__).resolve().parent.parent / "data"

db_path = data_dir / "stellar_sights.db"
csv_path = data_dir / "nph-transits-api.csv"

past_count = 3
upcoming_count = 3

columns = [
    "planetname",
    "midpointcalendar",
    "midpointjd",
    "propmidpointunc",
    "refname",
    "isdefault"
]

output_columns = columns + ["event_type"]


# STEP 2: Retrieve the curated exoplanet catalog

def get_planets():

    if not db_path.is_file():
        raise RuntimeError("Stellar Sights database was not found.")

    with sqlite3.connect(db_path) as connection:

        planets = connection.execute("""
            SELECT pl_name, pl_orbper
            FROM exoplanets
            ORDER BY pl_name
        """).fetchall()

    names = [name for name, period in planets]

    if len(names) != 21 or len(set(names)) != 21:
        raise RuntimeError(
            "Expected 21 unique exoplanets in the catalog."
        )

    return planets


# STEP 3: Request transit predictions from NASA

def request_predictions(planet, begin_jd, end_jd):

    url = base_url + "?" + urlencode({
        "sname": planet,
        "begin": begin_jd,
        "end": end_jd,
        "default_ephem": 1,
        "format": "csv"
    })

    with urlopen(url, timeout=120) as response:

        raw = response.read().decode(
            "utf-8-sig",
            errors="replace"
        )

    # NASA can return a JSON error even when CSV is requested.
    try:
        result = json.loads(raw)

    except json.JSONDecodeError:
        result = None

    if isinstance(result, dict):

        message = result.get(
            "msg",
            "Unexpected JSON response from NASA."
        )

        raise RuntimeError(
            f"NASA Transit Service: {message}"
        )

    if not raw.strip():
        raise RuntimeError("NASA returned an empty response.")

    df = pd.read_csv(StringIO(raw))

    missing = set(columns) - set(df.columns)

    if missing:
        raise RuntimeError(
            f"NASA response is missing columns: {sorted(missing)}"
        )

    return df


# STEP 4: Select past and upcoming predicted midpoints


# STEP 4: Select distinct past and upcoming predicted midpoints


# STEP 4: Select distinct past and upcoming predicted midpoints

def get_events(planet, period, now_jd):

    period = float(period)

    if not math.isfinite(period) or period <= 0:
        raise ValueError(
            f"Invalid orbital period for {planet}."
        )

    window = max(past_count, upcoming_count) + 2

    begin_jd = now_jd - (window * period)
    end_jd = now_jd + (window * period)

    df = request_predictions(
        planet,
        begin_jd,
        end_jd
    )

    df = df.loc[
        df["planetname"] == planet,
        columns
    ].copy()

    df["midpointjd"] = pd.to_numeric(
        df["midpointjd"],
        errors="raise"
    )

    df["isdefault"] = pd.to_numeric(
        df["isdefault"],
        errors="coerce"
    )

    df = df.dropna(
        subset=["midpointjd", "refname"]
    )

    df = df[
        df["midpointjd"].between(begin_jd, end_jd)
    ]

    candidates = []

    # Group predictions by published reference
    for reference, group in df.groupby("refname"):

        group = (
            group.sort_values("midpointjd")
            .drop_duplicates(subset=["midpointjd"])
        )

        past = group[
            group["midpointjd"] < now_jd
        ].tail(past_count)

        upcoming = group[
            group["midpointjd"] >= now_jd
        ].head(upcoming_count)

        if len(past) != past_count:
            continue

        if len(upcoming) != upcoming_count:
            continue

        events = pd.concat(
            [past, upcoming],
            ignore_index=True
        )

        # Reject predictions that are too close together
        differences = events["midpointjd"].diff().dropna()

        if (differences < period * 0.5).any():
            continue

        # Prefer NASA's default reference
        default_reference = int(
            events["isdefault"].eq(1).all()
        )

        # Prefer lower prediction uncertainty
        uncertainty = pd.to_numeric(
            events["propmidpointunc"],
            errors="coerce"
        ).mean()

        if pd.isna(uncertainty):
            uncertainty = float("inf")

        candidates.append(
            (default_reference, uncertainty, reference, events)
        )

    if not candidates:

        raise RuntimeError(
            f"No complete set of distinct predictions for {planet}."
        )

    # Rank default references first, then lower uncertainty
    candidates.sort(
        key=lambda candidate: (
            -candidate[0],
            candidate[1],
            candidate[2]
        )
    )

    default_reference, uncertainty, reference, events = candidates[0]

    print("Reference selected:", reference)

    if default_reference:
        print("Using NASA default reference.")
    else:
        print("Using alternative NASA reference.")

    events["event_type"] = "predicted"

    return events[output_columns]




# STEP 5: Validate the complete transit catalog

def validate_transits(transits, planets):

    expected_names = {
        planet for planet, period in planets
    }

    expected_per_planet = past_count + upcoming_count

    counts = transits.groupby("planetname").size()

    if (
        set(counts.index) != expected_names
        or not counts.eq(expected_per_planet).all()
        or len(transits) != len(planets) * expected_per_planet
    ):
        raise RuntimeError(
            "Transit catalog validation failed."
        )


# STEP 6: Save the validated catalog

def save_transits(transits):

    temp_csv = csv_path.with_suffix(".csv.tmp")
    backup_csv = csv_path.with_suffix(".csv.bak")

    if temp_csv.exists() or backup_csv.exists():
        raise RuntimeError(
            "A temporary or backup transit CSV already exists. "
            "Check it before importing again."
        )

    had_csv = csv_path.exists()
    csv_replaced = False
    connection = None

    try:

        # Prepare the new frontend CSV before changing live data.
        transits.to_csv(temp_csv, index=False)

        connection = sqlite3.connect(db_path)

        # Stage the new SQLite table without replacing the live table.
        transits.to_sql(
            "transit_events_import",
            connection,
            if_exists="replace",
            index=False
        )

        connection.execute("BEGIN IMMEDIATE")

        connection.execute(
            "DROP TABLE IF EXISTS transit_events"
        )

        connection.execute("""
            ALTER TABLE transit_events_import
            RENAME TO transit_events
        """)

        # Keep the previous CSV available until SQLite commits.
        if had_csv:
            csv_path.replace(backup_csv)

        temp_csv.replace(csv_path)
        csv_replaced = True

        connection.commit()

    except Exception:

        if connection is not None:
            connection.rollback()

        # Restore the previous frontend CSV if publishing failed.
        if backup_csv.exists():
            backup_csv.replace(csv_path)

        elif csv_replaced and not had_csv:
            csv_path.unlink(missing_ok=True)

        raise

    finally:

        if connection is not None:
            connection.close()

        temp_csv.unlink(missing_ok=True)

    if backup_csv.exists():

        try:
            backup_csv.unlink()

        except OSError:
            print(
                "Warning: import succeeded, but the old CSV "
                "backup could not be removed."
            )


# STEP 7: Run the importer

def main():

    print("Stellar Sights Transit Import")

    try:

        planets = get_planets()

        print("Total planets:", len(planets))

        now_jd = pd.Timestamp(
            datetime.now(timezone.utc)
        ).to_julian_date()

        all_transits = []

        for planet, period in planets:

            print(
                "\nDownloading transit predictions for:",
                planet
            )

            events = get_events(
                planet,
                period,
                now_jd
            )

            all_transits.append(events)

            print("Records retrieved:", len(events))

        transits = pd.concat(
            all_transits,
            ignore_index=True
        )

        validate_transits(transits, planets)

    except Exception as error:

        print("\nTransit import FAILED.")
        print("Error:", error)
        print("Existing transit catalog was not changed.")

        return 1

    print("\nTransit validation PASSED!")

    try:
        save_transits(transits)

    except Exception as error:

        print("\nCould not save the transit catalog.")
        print("Error:", error)
        print("Check the database and CSV before retrying.")

        return 1

    print("\nTransit predictions saved to SQLite and CSV.")
    print("Total planets:", len(planets))
    print("Total transit records:", len(transits))
    print("\nTransit import complete!")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())