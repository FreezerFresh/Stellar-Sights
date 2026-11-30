
import pandas as pd
import sqlite3
from urllib.parse import urlencode

# STEP 1: Connect to NASA Exoplanet Archive

# NASA Exoplanet Archive API
base_url = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync"

# Request our 21 curated transiting exoplanets
query = """
SELECT
    pl_name,
    hostname,
    ra,
    dec,
    pl_orbper
FROM pscomppars
WHERE tran_flag = 1
AND pl_name IN (
    '55 Cnc e',
    'GJ 1214 b',
    'GJ 436 b',
    'HAT-P-1 b',
    'HAT-P-12 b',
    'HAT-P-13 b',
    'HAT-P-14 b',
    'HAT-P-17 b',
    'HAT-P-18 b',
    'HAT-P-26 b',
    'HAT-P-30 b',
    'HAT-P-32 b',
    'HD 149026 b',
    'HD 189733 b',
    'HD 209458 b',
    'HD 80606 b',
    'TrES-4 b',
    'WASP-12 b',
    'WASP-15 b',
    'WASP-17 b',
    'WASP-18 b'
)
ORDER BY pl_name
"""

# Build the API request URL
url = base_url + "?" + urlencode({
    "query": query,
    "format": "csv"
})

# STEP 2: Import the data using Pandas

df = pd.read_csv(url)

# Verify NASA returned exactly our requested planets
expected = {
    "55 Cnc e", "GJ 1214 b", "GJ 436 b",
    "HAT-P-1 b", "HAT-P-12 b", "HAT-P-13 b",
    "HAT-P-14 b", "HAT-P-17 b", "HAT-P-18 b",
    "HAT-P-26 b", "HAT-P-30 b", "HAT-P-32 b",
    "HD 149026 b", "HD 189733 b", "HD 209458 b",
    "HD 80606 b", "TrES-4 b", "WASP-12 b",
    "WASP-15 b", "WASP-17 b", "WASP-18 b"
}

if "pl_name" not in df.columns:
    raise SystemExit("Import failed: planet names are missing.")

received = set(df["pl_name"].dropna())

if received != expected or len(df) != len(expected):
    print("Missing planets:", expected - received)
    print("Unexpected planets:", received - expected)
    raise SystemExit("Import failed. Existing catalog was not changed.")

print("Catalog validation PASSED!")

# Remove duplicate names, if any
df = df.drop_duplicates(subset=["pl_name"])


# Display the first five exoplanets
print("First five imported exoplanets:")
print(df.head())

# STEP 3: Save the data as a CSV file

df.to_csv("data/exoplanets.csv", index=False)

print("\nExoplanet data saved successfully!")
print("Total exoplanets imported:", len(df))

# STEP 4: Create the SQLite database

connection = sqlite3.connect("data/stellar_sights.db")

# Import the exoplanet data into a SQL table
df.to_sql(
    "exoplanets",
    connection,
    if_exists="replace",
    index=False
)

connection.close()

print("\nSQLite database created successfully!")

# STEP 5: Verify the SQLite database

connection = sqlite3.connect("data/stellar_sights.db")

cursor = connection.cursor()

# Count the number of exoplanets
cursor.execute("SELECT COUNT(*) FROM exoplanets")

total = cursor.fetchone()[0]

print("\nTotal exoplanets in SQLite database:", total)

# Retrieve the first five exoplanets
cursor.execute("SELECT * FROM exoplanets LIMIT 5")
print("\nFirst five exoplanets stored in SQLite:")

for planet in cursor.fetchall():
    print(planet)


connection.close()

print("\nDatabase verification complete!")
