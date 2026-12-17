# Chronolysis — GCD cycle analytics

*Chrono* (time, as in chronopotentiometry, the technique behind GCD) + *lysis* (splitting, as in analysis). A sister tool for cyclic voltammetry is planned as **Voltalysis**.

Splits a galvanostatic charge–discharge (GCD) record into individual cycles. It is built for long stability runs (thousands of cycles) and for picking out 3 consecutive cycles for capacitance. It reads Ivium exports directly and runs entirely in your browser; nothing is uploaded.

## Run it

- **Easiest:** double-click `index.html` (or `start-windows.bat`). No server, Python, or internet is needed.
- **Hosted:** deploy the folder as a static site (Vercel preset **Other**, no build command, output directory `.`).

## How to use

1. **Load your data**: drop a file anywhere on the page, click the drop zone, paste the data, or press *Try sample data*.
2. **Data & reference**: the detected time, potential and current columns are shown as tags (*Change columns* to override), with the units and **reference electrode** always visible. Every potential axis and column is labelled against the reference, e.g. “E (V vs Ag/AgCl)”. *Cycle detection* shows how many cycles were found (Ag/AgCl sat. KCl +0.197 V, 3.5 M +0.205, 3 M +0.210, 1 M +0.235, SCE +0.241, Hg/HgO +0.098 V vs SHE; the value is editable). Potentials can be shown as measured, vs SHE, or vs RHE (E_RHE = E_SHE + 0.0591·pH). Conversion shifts absolute potentials only (peak, end of charge, after IR drop, minimum, mean discharge potential, charts, and an optional converted raw-potential column). ΔV, IR drop, ESR, Cs, energy and power are unchanged.

   **Columns**: time, potential and (optionally) current are picked automatically, and each option shows its first value so you can confirm the choice. Ivium data is usually `Time /s`, `I /mA` (or `I /A`), `E /V`. That's what you get when you copy Ivium's *Result data* table, and it's the column order inside `.idf` files.
3. **Cycles**: separation runs automatically. Each cycle ends at its **discharge minimum**, and that same point starts the next cycle. With a current column the minimum is located exactly at the current switch; without one it comes from the potential trace. *Options* (collapsed) holds the expected-cycle check and, without current, an optional potential window.
3. **Calculation**: choose the cell assembly (3-electrode, or 2-electrode symmetric with Cs × 4), the Cs method and the ΔV basis. These are always visible. The app reports how straight your discharge curves are (mean R²) and recommends a method: straight line if R² ≥ 0.99, otherwise the area method (Eq. 7); the **i** next to *Cs method* explains why, with a sketch of each curve type (straight discharge with Δt and ΔV; curved discharge with the shaded ∫V dt area used by Eq. 7). The electrode area defaults to 1 cm²; enter the active mass (µg, mg or g) for per-gram values instead of areal values (mF/cm², µWh/cm², mW/cm²). With neither, energy and power density are not shown. Expected-cycle check and potential window are under *Cycle detection* in step 2. Every field you can type into is highlighted in amber.

After loading, choose what you need. You can switch any time with the tabs at the top:
- **Results per cycle**: result cards, the results table, **Key trends** (Cs, IR drop, energy density, power density, η and a Ragone plot for the selected cycles), the overlay and the stability chart.
- **Raw data**: full run, single cycle, overlay and export of the separated raw data. The time-from-start explanation (t′ = t − t₀, with t₀ for each cycle) sits behind the **i** next to that column option.

Then:
- **Result cards** at the top: cycle count, capacity retention, mean coulombic efficiency, and capacity. Click a card to plot that metric across cycles.
- **Cycle ranges**: the Full run and Stability charts each take a cycle range (e.g. 1–50 or 9990–10000) to zoom in; *All* resets.
- **Results per cycle**: choose *All cycles*, *One cycle*, a *Range* or a *List* (e.g. `1, 10, 100-110`). Table, copy and download then cover just those cycles. One row per cycle and one column per quantity (cycle numbers in the first column), placed right under the cycle chart. Click a row to open that cycle; use *Columns* to choose what to copy (or the *Key stability set*). It holds every value per cycle (start/end time, charge/discharge time, peak potential, E at end of charge, E after IR drop, minimum potential, IR drop, ESR, discharge window, charge and discharge capacity, CE, retention, capacitance, charge/discharge energy, energy efficiency, mean discharge potential, power), ready to copy or download.
- **Full run**: the whole trace with cycle boundaries marked. Click anywhere on it to open that cycle.
- **Cycle**: plots one cycle and lists its times, capacity, coulombic efficiency, capacitance, energy, power, energy efficiency, IR drop, ESR, E max and E min. Use ‹ › or the ← → keys to step through cycles.
- **Overlay cycles**: type any list, e.g. `1, 10, 100-110`, `1-10000:1000` (every 1000th) or `last` (up to 50 cycles), or use a preset. Plot against time, or against capacity with charge and discharge each starting at zero. *Copy these cycles* exports exactly that set.
- **Copy or download**: choose *Selected cycle*, *3 consecutive cycles*, *Range*, or *All cycles*, then press *Copy for Excel / Origin* (tab separated) or *Download CSV*. Under *Columns per cycle* (collapsed) choose any of: Time as recorded, Time from cycle start (t′ = t − t₀, where t₀ is the cycle's first time), Current, Potential, and Capacity (from 0 for each charge and discharge, in mAh or mAh/g). The preview shows t₀ for each cycle.
- **Stability**: any of those values across all cycles, with a copyable or downloadable summary table.

Formulas follow Saleem et al., *ChemistrySelect* 2024, 9, e202400809 (doi:10.1002/slct.202400809), §2.6–2.7. Units come from the column headers; check them under *Units* in step 2. Choose the cell type, Cs method and ΔV basis under step 4, *Equations*.

| Quantity | Formula | Paper |
|---|---|---|
| Specific capacitance (default, for non-linear curves) | Cs = 2·Im·∫V dt / ΔV², with Im = I/m and ∫V dt the area under the discharge curve above its end potential | Eq. 7 |
| Specific capacitance (linear option) | Cs = I·Δt / (m·ΔV) | — |
| Symmetric two-electrode device | Cs × 4, m = both electrodes | Eq. 13 |
| Specific capacity | Qs = Cs·ΔV (C/g) | Eq. 6 |
| Coulombic efficiency | η = Δt_d / Δt_c × 100 (also given charge-based, Q_d/Q_c) | Eq. 8 |
| ESR | R = ΔU / ΔI at the charge→discharge switch | Eq. 9 |
| Energy density | E = Cs·ΔV² / 7.2 (Wh/kg) | Eq. 14 |
| Power density | P = 3600·E / Δt_d (W/kg); the paper's 3.6·E/t gives the same number in kW/kg | Eq. 15 |
| Capacitance retention | Cs(n) / Cs(first complete cycle) | — |

ΔV is the discharge window after the IR drop by default, or the full window including it. For a straight-line discharge the area and linear methods give the same Cs. Copies of the results table start with a line recording the equations and mass used.

Each section's **i** button explains the method in plain words. Every numbered citation opens the exact supporting passage: page, line range and section for Stoller & Ruoff (arXiv preprint 1005.0805), printed page and section for Brousse et al. (open access), and page, section and equation for Zhang & Pan (eScholarship manuscript). Each reference card links the DOI and the free copy.

## Supported files

CSV, TSV, TXT, DAT and Ivium `.idf`/ASCII exports, separated by commas, tabs, semicolons or spaces. Decimal commas (`0,123`) are supported. Instrument metadata above the data is skipped automatically, and the file panel says how many lines were skipped. In an `.idf` file the `primary_data` block is read as Time /s, I /A, E /V. Sections after it and the binary padding at the end are ignored. Excel workbooks must be saved as CSV first. The file size limit is 50 MB.

## Detection (potential minimum mode)

A cycle boundary is the minimum potential between a discharge and the next charge. A minimum is accepted only after the potential has fallen and then risen again by 20% of the 1st–99th percentile potential swing. This is hysteresis, as in a Schmitt trigger, and has no setting to tune.

The optional potential window and E-step only accept a boundary when the preceding peak reaches max − tolerance and the trough reaches min + tolerance. Without an E step, the tolerance is 1% of the window. *Expected cycles* is an optional check: a mismatch is reported but never changes the result.

The minimum row ends one cycle and starts the next, so it appears in both. In charge and energy sums its interval is counted once, in the cycle it ends.

## Exports

Each cycle gets two or three columns (time, [current,] potential) with one blank column between cycles. Original text values are copied exactly unless *Start each cycle's time at 0* is ticked. A single export holds up to 3,000 cycles (at most 11,999 columns with current included, within Excel's 16,384-column limit). Runs with more cycles are offered as groups of 3,000, or you can export a custom range.

The stability summary assumes constant current. Charge time runs from the start of the cycle to its highest potential, and discharge time from there to the cycle end. With equal charge and discharge currents, t_d/t_c equals coulombic efficiency and discharge-time retention equals capacitance retention. Retention is relative to the first complete cycle.

## Files

```
assets/            Logo mark (chronolysis-mark.svg) and browser-tab icon (favicon.svg)
index.html          Page layout
style.css           Appearance
app.js              Page logic, charts, exports
core.js             Parsing, detection, summaries (no dependencies)
worker.js           Background processing (runs in a Web Worker)
start-windows.bat   Opens index.html
tests/core.test.js  Node tests: npm test
```

Created by Adnan Mahmood · BS MME, Batch 2022–2026 · made for NMP · https://adnan-mahmood.vercel.app/

### Key trends

The results view opens with a wide **Cs and IR drop vs cycle** chart on twin axes (Cs in F/g with a mass, mF/cm² with only an area; IR drop in mV), followed by energy, power, η, Ragone, retention and ESR tiles.
