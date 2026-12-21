# Fastest Phone Normalizer

[![make.fun bounty](https://make.fun/badge/u-hazel-marten-61-8892-fastest-phone-normalizer-bf083984.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-fastest-phone-normalizer-bf083984)
[![rank](https://make.fun/badge/u-hazel-marten-61-8892-fastest-phone-normalizer-bf083984/soluska/u-hazel-marten-61-8892-fastest-phone-normalizer-bf083984/rank.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-fastest-phone-normalizer-bf083984)
[![reward](https://make.fun/badge/u-hazel-marten-61-8892-fastest-phone-normalizer-bf083984/soluska/u-hazel-marten-61-8892-fastest-phone-normalizer-bf083984/reward.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-fastest-phone-normalizer-bf083984)

Entry for the make.fun bounty
[Fastest Phone Normalizer](https://make.fun/bounty/u-hazel-marten-61-8892-fastest-phone-normalizer-bf083984):
normalize one phone number per line to `+<calling code><national number>`
form, or print `INVALID` when the line does not follow the rules. Among
entries that pass every hidden test, the fastest one wins.

## How it works

The program reads the single `.in` file from `/input` and writes answers
to `/output` under the same name with a `.out` extension (the directories
can be overridden with the `INPUT_DIR` / `OUTPUT_DIR` environment
variables for local testing).

Everything runs on raw bytes in a single pass — no per-line regex and no
string splitting:

- Lines are split on LF (a CR right before LF is ignored; a final partial
  line still counts).
- An extension tail (`x`, `ext`, `ext.`, `extension`, or `#`, followed by
  1–6 digits) is validated and dropped.
- Noise characters (space, tab, `-`, `.`, `/`, `(`, `)`) are dropped
  anywhere; a single `+` is allowed only before any digit.
- Prefixes: `+`, `00`, and `011` introduce an international number; a
  bare 10-digit number starting with 2–9 is treated as North American
  (`+1`); a leading `0` any other way is invalid.
- The calling code must be one of 46 known codes. Each code carries a
  trunk-zero flag (drop one leading `0` of the national part) and an
  exact set of allowed national lengths, stored as a bit mask in flat
  lookup tables indexed by the numeric code.
- The national part must not start with `0` (Italy `+39` keeps its
  leading zero) and under `+1` must start with 2–9.

Digits of the current line live in a reused typed array and answer bytes
are written directly into a preallocated output buffer, so the hot loop
allocates nothing per line.

## Examples

| Input | Output |
| --- | --- |
| `+1 (415) 555-2671` | `+14155552671` |
| `0044 20 7946 0958` | `+442079460958` |
| `+49 (0)30 1234567` | `+49301234567` |
| `011 61 2 9374 4000` | `+61293744000` |
| `(415) 555-2671ext12` | `+14155552671` |
| `+39 06 6982 1234` | `+390669821234` |
| `020 7946 0958` | `INVALID` |
| `555-0199` | `INVALID` |

## Run

```sh
node main.ts
```

Requires Node 22 or newer (built-in modules only).
