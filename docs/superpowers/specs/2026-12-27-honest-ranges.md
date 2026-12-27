# Honest what-if ranges: method and pass criterion

Written on 2026-12-27 **before** any of the results below existed. Changes after the first result are listed at the end, with
the reason; the pass criterion is not changed.

## Problem
The app shows a 10 to 90 % range from 200 random draws. The draws only vary which inferred turnaround exists and how much slack a
train uses. They do not know that the model itself is wrong. The published 43 % (`results/cases.json`) was measured on the ranges of
the *forecast*, which also contain everyday randomness; the ranges the app shows have never been measured at all.

## What can be tested
The effect of a closure on a day it did not happen on cannot be observed. A real standstill can: there the closure is part of the
real day and the day *without* it is missing. So the test turns the what-if around:

1. A real standstill: a station without any movement for 25 to 240 minutes, at least 8 events due, at least 70 % of them later
   rather than cancelled (the published rule in `domino.disruptions`). Up to 3 per day, the largest first, at least 50 km apart.
2. The day without it is estimated: everything up to the last movement before the standstill as observed, everything after as
   the median of 60 forecasts that know nothing of a closure. Later cancellations are not revealed.
3. On that day the engine of the app runs exactly as in the browser: closure of the station from the last to the next movement,
   central scenario and 200 draws.
4. For each train the app would list (central extra delay of at least 3 minutes) the predicted extra delay at its worst stop is
   compared with the observed one: real time minus time without closure, at the same stop, not below 0 ("not later").

The observed value contains everyday randomness that nobody can separate from the effect of the closure. Ranges that hold it are
therefore wider than ranges for the pure effect. That errs on the safe side and is said in the app.

## Days
| Use | Days |
|---|---|
| fit of the range formula | usable days February to July 2026 that were **not** among the 60 days the network was fitted on |
| conformal correction | usable days of August 2026 |
| proof | usable days of **November 2026**: on disk since the first download, never ingested, scored or looked at |

September and October (test period) are not used for anything here. The quality rule for a usable day is unchanged; verdicts on
older days stay frozen. Everything is run on the proof days once.

## Formula
Per train, for the lower and the upper end, separately for trains held at the closure itself and trains that got the delay passed on.
Three candidates; the smallest mean pinball loss at 10 and 90 % in 5-fold cross-validation over whole days of the fit period
wins, a simpler one wins if it is within 1 %:
- A: observed minus predicted, quantiles in bins of the predicted delay (3, 6, 12, 20, 40 minutes), interpolated between bin centres;
- B: linear quantile regression on the predicted delay and the length of the closure;
- C: B plus width of the draws, time since the closure began and long-distance yes/no.

Then August widens (or narrows) each end by the conformal amount, per end and per group.

Totals ("how many trains", "minutes on average"): the unit is the closure, not the train. Observed / predicted per closure, 10 and
90 % quantile over all closures of fit period and August. A train counts as really hit if it was at least 3 minutes later than
without the closure; the number expected from everyday randomness alone is subtracted. It is measured with placebo closures:
same place and time, on the nearest usable day of the same weekday without a standstill there.

"Calm again" cannot be observed (everyday randomness hides the end of the wave), so it gets no range. Closures of a line between
two stations cannot be found in the data; the app uses the same formula for them and says that it is untested there.

## Pass criterion, on November only
1. Trains: the 80 % range holds between 75 and 90 % of the observed extra delays, pooled; at least 70 % in each of the two groups;
   at most 15 % lie above the upper end.
2. Totals: each range holds at least 70 % of the closures.
3. Reported without a threshold: 95 % interval by resampling days, coverage per closure, width, the old ranges on the same trains, and
   a range that ignores the engine (quantiles by closure length only). If the engine's ranges are not better than that by
   pinball loss, the app says so.
4. Also reported: the same on all standstills with at least 30 % of the events not cancelled, and the share of trains cancelled.

If 1 or 2 fails, the failure is published, the app shows no "80 %" claim for that number, and the proof days are not reused.

## Details fixed while writing the code, still before any result
- Trains of lines that hardly ever have live data are not scored (`silent_lines`, the rule of the benchmark): their "punctual" is
  the timetable, not an observation.
- Trains are compared up to 300 minutes after the closure began; a day's standstills beyond that are other events.
- The worst stop of a train is a stop it calls at, not a station it passes, because only stops are observed.

## Change before any result: November is incomplete, July joins it
Ingesting November showed that the source has a reporting hole of two to five hours around midday on every day but the first (one
usable day of 30 by the unchanged rule). Nothing had been rehearsed, fitted or scored when this was written; how many standstills
remain was not known either.
- **November stays the proof month, but only its clear hours count.** An hour is part of a hole if its share of exact zeros is more
  than 0.12 above the usual one (the published threshold, usual = median before November), or if it lies next to such an hour.
  A standstill counts if no hole lies between two hours before it and one hour after it. Its trains are compared until the next
  hole begins, at most 300 minutes. Mostly mornings and evenings remain; afternoon peaks are missing.
- **July becomes a second proof.** The unused days from 1 July on leave the fit period and are scored once with the same criterion.
  They cover all hours of the day, but lie among days the network was fitted on, so they are the weaker proof in time.
- A proof set decides if it has at least 20 closures and 300 trains. The app claims "8 of 10" for a number only if every deciding
  set passes; if none decides, nothing is claimed.
- By-chance rates come from the fit period and August only.

Added the same day after a review by the project's head, still before any result:
- **Which trains count is decided by the timetable alone**, in every part: planned time at the stop in question at most 300 minutes
  after the closure began. Before a reporting hole the planned time must also lie a margin ahead of it, so that late trains do not
  slide into the hole and drop out. The margin is the 95 % quantile of the total delay of the trains compared on the fit days; it is
  stored as `margin` in `results/ranges.json` before the proof is scored.
- Inside a hole the source reports "exactly on time" instead of nothing. A train that is recorded so, but was last seen so late
  that it came during the hole, counts as lost. Their number is reported, and the coverage is given twice: without them (this
  one has to meet the criterion) and with all of them as misses.
- A set below 20 closures or 300 trains is not a pass. If neither set reaches that, the app makes no "8 of 10" claim at all.
- Trains of one closure are not independent. The interval of the coverage comes from resampling whole days.
- README and app say what the proof leaves out: no afternoon peak in November, and July lies among the days the network was fitted on.
- To save computing time on the shared machine, placebo closures are run for the first of the up to three standstills of a day only.

## Error found on the fit days, corrected before any proof day was replayed
The first replays closed the station from the minute of the last movement on. That blocked the very train whose movement marks the
beginning, in the model for the whole length, in reality not at all: 272 of 1,946 trains held at the closure, about one per
standstill, all with an observed extra delay of 0. The closure now begins one minute later. All fit and August replays were
run again, except the placebos: on their day no last train marks the beginning, so they had no such error. A formula learned from the wrong ones was thrown away. No other rule was changed.

## Result (scored once, 2026-12-27, `results/ranges_proof.json`)
Formula C was chosen: cross-validated loss 3.007, against 3.047 for B, which missed the 1 % rule narrowly.

| | November | July | needed |
|---|---|---|---|
| standstills / trains | 83 / 647 | 45 / 405 | 20 / 300 |
| trains inside the range | **72.8 %** (95 %: 67.0 to 78.6) | 83.0 % (78.6 to 86.4) | 75 to 90 % |
| held at the closure itself | **67.6 %** | 74.8 % | 70 % |
| delayed by another train | 87.9 % | 96.1 % | 70 % |
| above the upper end | 13.3 % | 6.7 % | at most 15 % |
| number of trains, closures inside | 86.7 % | 75.6 % | 70 % |
| average minutes, closures inside | 72.3 % | 80.0 % | 70 % |

**The ranges for single trains failed** on November, so nothing claims "8 of 10" for them. The totals passed. No train was lost in a
reporting hole. A range that only knows the length of the closure is slightly worse in November (loss 3.51 against 3.42)
and slightly better in July (2.02 against 2.10): the engine adds next to nothing to the range of a single train. The ranges the
app showed before held 7.3 % and 10.9 % of the same trains. These days are used up.
