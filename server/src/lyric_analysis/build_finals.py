"""Regenerate finals.txt with Python 3 and ICU 74.2 uconv. Not run by Cargo."""
from collections import defaultdict
from pathlib import Path
import re
import subprocess
import unicodedata


# Group common medial variants, preserving the main vowel and nasal coda.
families = {
    "a": "a ia ua", "ai": "ai uai", "an": "an ian uan", "ang": "ang iang uang",
    "ao": "ao iao", "e": "e", "ei": "ei ui", "en": "en un", "eng": "eng",
    "er": "er", "i": "i", "ie": "ie ue ve", "in": "in", "ing": "ing",
    "o": "o uo", "ong": "ong iong", "ou": "ou iu", "u": "u", "ü": "v",
}
family = {spelling: name for name, spellings in families.items() for spelling in spellings.split()}


def final(reading):
    decomposed = unicodedata.normalize("NFD", reading).replace("u\u0308", "v")
    syllable = "".join(c for c in decomposed if not unicodedata.combining(c))
    if syllable in ("yu", "ju", "qu", "xu"):
        return "ü"
    if syllable == "ye":
        return "ie"
    return family.get(re.sub("^[^aeiouv]*", "", syllable))


# One isolated character per line, so adjacent codepoints never form phrases.
chars = [chr(i) for i in range(0x3400, 0xA000) if not 0x4DC0 <= i < 0x4E00]
readings = subprocess.run(["uconv", "-x", "Han-Latin; Lower"], input="\n".join(chars),
                          encoding="utf-8", check=True, stdout=subprocess.PIPE).stdout.splitlines()
groups = defaultdict(list)
for char, reading in zip(chars, readings, strict=True):
    if key := final(reading):
        groups[key].append(char)
assert set(groups) == set(families)
with Path(__file__).with_name("finals.txt").open("w", encoding="utf-8", newline="\n") as output:
    for key, group in sorted(groups.items()):
        for start in range(0, len(group), 96):
            print(key, "".join(group[start:start + 96]), file=output)
print(sum(map(len, groups.values())), "characters in", len(groups), "rhyme families")
