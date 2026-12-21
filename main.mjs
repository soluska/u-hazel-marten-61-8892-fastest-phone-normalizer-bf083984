// Fastest Phone Normalizer
//
// Reads the single .in file from the input directory (default /input),
// normalizes one phone number per line to E.164-like "+<code><national>"
// form (or INVALID), and writes the answers to the output directory
// (default /output) under the same name with a .out extension.
//
// The whole input is processed as bytes in one pass: no per-line regex,
// no string splitting. Digits of the current line are kept in a reused
// typed array, country codes are looked up in flat tables indexed by
// their numeric value, and answer bytes are written straight into a
// preallocated output buffer.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const inputDir = process.env.INPUT_DIR || "/input";
const outputDir = process.env.OUTPUT_DIR || "/output";

// Country table: [calling code, trunk-zero flag, ...allowed national lengths]
// trunk flag 1 means a single leading 0 of the national part is dropped.
// Allowed lengths are an exact set, encoded below as a bit mask.
const COUNTRIES = [
  [1, 0, 10],
  [20, 1, 8, 9, 10], [27, 1, 9],
  [30, 0, 10], [31, 1, 9], [32, 1, 8, 9], [33, 1, 9], [34, 0, 9],
  [39, 0, 6, 7, 8, 9, 10, 11],
  [40, 1, 9], [41, 1, 9], [44, 1, 9, 10], [45, 0, 8],
  [46, 1, 7, 8, 9], [47, 0, 8], [48, 0, 9],
  [49, 1, 6, 7, 8, 9, 10, 11],
  [51, 1, 8, 9], [52, 0, 10], [55, 1, 10, 11], [56, 0, 9],
  [60, 1, 8, 9, 10], [61, 1, 9], [64, 1, 8, 9, 10],
  [65, 0, 8], [66, 1, 8, 9],
  [81, 1, 9, 10], [82, 1, 8, 9, 10], [84, 1, 9, 10], [86, 1, 10, 11],
  [90, 1, 10], [91, 1, 10], [92, 1, 9, 10], [94, 1, 9],
  [212, 1, 9], [234, 1, 8, 10], [254, 1, 9],
  [351, 0, 9], [353, 1, 7, 8, 9], [380, 1, 9],
  [420, 0, 9], [852, 0, 8], [886, 1, 8, 9],
  [966, 1, 9], [971, 1, 8, 9], [972, 1, 8, 9],
];

// Lookup tables split by code length (1, 2 or 3 digits). Each entry packs
// the allowed-length mask and the trunk flag: value = (mask << 1) | trunk.
// Zero means "not a calling code". No code is a prefix of another code,
// so at most one length can match a given digit sequence.
const codeTables = [null, new Int32Array(10), new Int32Array(100), new Int32Array(1000)];
for (const [code, trunk, ...lengths] of COUNTRIES) {
  let mask = 0;
  for (const length of lengths) mask |= 1 << length;
  const codeLength = code < 10 ? 1 : code < 100 ? 2 : 3;
  codeTables[codeLength][code] = (mask << 1) | trunk;
}

const inputName = readdirSync(inputDir).find((name) => name.endsWith(".in"));
if (inputName) {
  const input = readFileSync(join(inputDir, inputName));

  // Count lines first so the output buffer can be sized tightly instead
  // of 8 bytes per input byte. A line ends at each LF; a final partial
  // line without LF adds one more, and an empty file has no lines.
  let lineCount = 0;
  for (let i = 0; i < input.length; i++) {
    if (input[i] === 10) lineCount++;
  }
  if (input.length > 0 && input[input.length - 1] !== 10) lineCount++;

  // Output bound, per line including its LF: a valid answer is at most
  // lineLength + 3 bytes (the bare 10-digit case gains "+1" and the LF;
  // every other valid case gains at most "+" and the LF, since its
  // digits are a subset of the line), and INVALID is 8 bytes, which is
  // at most lineLength + 3 once lineLength >= 5. The worst excess over
  // the input bytes a line occupies is an empty line: 1 input byte (the
  // LF) producing 8 output bytes, an excess of 7 (a lone final byte
  // without LF is the same). So total output is at most
  // input.length + 7 * lineCount; the +16 keeps a non-empty minimum
  // allocation for an empty file. allocUnsafe avoids paying to zero
  // the spare capacity.
  const output = Buffer.allocUnsafe(input.length + 7 * lineCount + 16);
  let outPos = 0;

  // Reused digit store for the current line. A valid number has at most
  // 18 digits (3 prefix + 3 code + 1 trunk + 11 national), so anything
  // longer is INVALID no matter what follows.
  const digits = new Uint8Array(32);

  const writeInvalid = () => {
    output[outPos++] = 73; // I
    output[outPos++] = 78; // N
    output[outPos++] = 86; // V
    output[outPos++] = 65; // A
    output[outPos++] = 76; // L
    output[outPos++] = 73; // I
    output[outPos++] = 68; // D
    output[outPos++] = 10; // \n
  };

  // Case-insensitive match of a lowercase marker word at position i.
  // A "." in the word (as in "ext.") must match exactly.
  const matchesWord = (i, end, word) => {
    if (i + word.length > end) return false;
    for (let k = 0; k < word.length; k++) {
      const byte = input[i + k];
      const want = word.charCodeAt(k);
      if (byte !== want && (byte | 32) !== want) return false;
    }
    return true;
  };

  // Step 1: validate an extension tail starting at i (first letter or '#'
  // of the line). Shape: marker, spaces/tabs, 1-6 digits, spaces/tabs, end.
  const validExtension = (i, end) => {
    let pos;
    if (input[i] === 35) {
      pos = i + 1; // "#"
    } else if (matchesWord(i, end, "extension")) {
      pos = i + 9;
    } else if (matchesWord(i, end, "ext.")) {
      pos = i + 4;
    } else if (matchesWord(i, end, "ext")) {
      pos = i + 3;
    } else if ((input[i] | 32) === 120) {
      pos = i + 1; // "x"
    } else {
      return false;
    }
    while (pos < end && (input[pos] === 32 || input[pos] === 9)) pos++;
    let count = 0;
    while (pos < end && input[pos] >= 48 && input[pos] <= 57) {
      pos++;
      count++;
    }
    if (count < 1 || count > 6) return false;
    while (pos < end && (input[pos] === 32 || input[pos] === 9)) pos++;
    return pos === end;
  };

  // Process one line, input[start..end), appending its answer line.
  const processLine = (start, end) => {
    // Step 2: scan the number part, collecting digits. Noise characters
    // (space, tab, "-", ".", "/", "(", ")") are dropped wherever they
    // appear; a single "+" is allowed only before any digit. The first
    // letter or "#" begins the extension tail (step 1), which is
    // validated and then discarded. Anything else is INVALID.
    let digitCount = 0;
    let hasPlus = false;
    for (let i = start; i < end; i++) {
      const byte = input[i];
      if (byte >= 48 && byte <= 57) {
        if (digitCount >= 19) return writeInvalid();
        digits[digitCount++] = byte - 48;
      } else if (byte === 43) {
        // "+"
        if (hasPlus || digitCount > 0) return writeInvalid();
        hasPlus = true;
      } else if (
        byte === 32 || byte === 9 || byte === 45 || byte === 46 ||
        byte === 47 || byte === 40 || byte === 41
      ) {
        // noise: space, tab, "-", ".", "/", "(", ")"
      } else if (
        byte === 35 ||
        (byte >= 65 && byte <= 90) ||
        (byte >= 97 && byte <= 122)
      ) {
        if (!validExtension(i, end)) return writeInvalid();
        break;
      } else {
        return writeInvalid();
      }
    }
    if (digitCount === 0) return writeInvalid();

    // Step 3: prefix handling, first matching case wins, one prefix only.
    let first = 0; // index of the first digit of code+national
    if (hasPlus) {
      // Digits already are calling code + national number.
    } else if (digitCount >= 2 && digits[0] === 0 && digits[1] === 0) {
      first = 2; // international prefix "00"
    } else if (
      digitCount >= 3 && digits[0] === 0 && digits[1] === 1 && digits[2] === 1
    ) {
      first = 3; // international prefix "011"
    } else if (digits[0] === 0) {
      return writeInvalid();
    } else if (digitCount === 10 && digits[0] >= 2) {
      // Bare 10-digit North American number.
      output[outPos++] = 43; // "+"
      output[outPos++] = 49; // "1"
      for (let i = 0; i < 10; i++) output[outPos++] = digits[i] + 48;
      output[outPos++] = 10;
      return;
    }
    // Otherwise the digits already are calling code + national number.

    const remaining = digitCount - first;
    if (remaining === 0) return writeInvalid();

    // Step 4: match the calling code against the table. Try 1, 2, then 3
    // digits; the no-prefix property means the first hit is the code.
    let code = 0;
    let codeLength = 0;
    let info = 0;
    if (remaining >= 1) {
      info = codeTables[1][digits[first]];
      if (info !== 0) {
        code = digits[first];
        codeLength = 1;
      }
    }
    if (codeLength === 0 && remaining >= 2) {
      const value = digits[first] * 10 + digits[first + 1];
      info = codeTables[2][value];
      if (info !== 0) {
        code = value;
        codeLength = 2;
      }
    }
    if (codeLength === 0 && remaining >= 3) {
      const value =
        digits[first] * 100 + digits[first + 1] * 10 + digits[first + 2];
      info = codeTables[3][value];
      if (info !== 0) {
        code = value;
        codeLength = 3;
      }
    }
    if (codeLength === 0) return writeInvalid();

    // Step 5: drop one trunk zero when the table says the country has one.
    let nationalStart = first + codeLength;
    if ((info & 1) === 1 && nationalStart < digitCount && digits[nationalStart] === 0) {
      nationalStart++;
    }

    // Step 6: national length must be in the allowed set, must not start
    // with 0 (Italy +39 keeps its leading zero), and under +1 must start
    // with 2-9.
    const nationalLength = digitCount - nationalStart;
    const lengthMask = info >> 1;
    if (nationalLength <= 0 || ((lengthMask >> nationalLength) & 1) === 0) {
      return writeInvalid();
    }
    const nationalFirst = digits[nationalStart];
    if (code === 1) {
      if (nationalFirst < 2) return writeInvalid();
    } else if (code !== 39 && nationalFirst === 0) {
      return writeInvalid();
    }

    // Step 7: answer is "+" + calling code + national number. The code
    // digits and national digits are contiguous unless a trunk zero was
    // dropped between them, so write the two spans.
    output[outPos++] = 43; // "+"
    for (let i = first; i < first + codeLength; i++) {
      output[outPos++] = digits[i] + 48;
    }
    for (let i = nationalStart; i < digitCount; i++) {
      output[outPos++] = digits[i] + 48;
    }
    output[outPos++] = 10; // "\n"
  };

  // Split into lines on LF. A CR immediately before an LF is not part of
  // the line; the empty piece after a trailing LF is not a line; a final
  // partial line without LF is still processed; an empty file has no
  // lines at all.
  let lineStart = 0;
  while (lineStart < input.length) {
    const lf = input.indexOf(10, lineStart);
    let lineEnd;
    let next;
    if (lf === -1) {
      lineEnd = input.length;
      next = input.length;
    } else {
      lineEnd = lf;
      if (lineEnd > lineStart && input[lineEnd - 1] === 13) lineEnd--;
      next = lf + 1;
    }
    processLine(lineStart, lineEnd);
    lineStart = next;
  }

  mkdirSync(outputDir, { recursive: true });
  const outputName = inputName.slice(0, -3) + ".out";
  writeFileSync(join(outputDir, outputName), output.subarray(0, outPos));
}
