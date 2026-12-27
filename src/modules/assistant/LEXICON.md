# How Jarvis understands words

## Add your own words: one file, `lexicon/my-words.json`
Edit it, save, restart Jarvis. A mistake in the file is written to the log and skipped; everything else keeps working. (To keep the file elsewhere, set `JARVIS_WORDS_FILE=/path/my-words.json`.)
```json
{
  "names":   { "Mesho": ["حرفوش", "el 7arfoosh"] },
  "phrases": { "music.skip": ["اقلب الصفحة"], "rooms.move": ["طيرلي الواد {user} على {room}"] },
  "words":   { "pause": ["ايقاف"] },
  "artists": { "Abo El Anwar": ["ابو الانوار"] },
  "games":   { "Hollow Knight": ["هولو نايت"] }
}
```
- **names**: the name as in Discord, then what people call that person. (`/nickname add` does the same without a file.)
- **phrases**: the action, then whole sentences that start it. Slots: `{user}` `{users}` `{room}` `{n}` `{text}` `{query}` `{game}`; name the argument if needed, `{n:percent}`. Fixed values go after ` | `: `"اقفل علينا | locked=true"`. Action names are the keys of `lexicon/actions.json`.
- **words**: one more word for a group of `lexicon/words.json` (`pause`, `skip`, `up`, `down`, `bring`, `move`, `mute`...). It then works in every sentence that uses the group.
- **artists**, **games**: the English name, then the spellings.

Spelling does not have to be exact: hamza, ة/ه, ى/ي, diacritics, stretched letters and Arabic digits are the same to Jarvis. Own phrases cannot skip rights or buttons.

## Files
| File | What |
|---|---|
| `lexicon/words.json` | word groups: Egyptian, Franco, English, English in Arabic letters, common mishearings |
| `lexicon/actions.json` | sentence patterns for each of the 167 actions |
| `lexicon/games.json`, `artists.json`, `crew.json` | gamer terms, artists, crew names (`heard` = speech only) and room names |
| `lexicon.js` | the engine; `RISKY` = actions that need clear words |
| `songs.js` | takes the title out of "شغل ..." |
| `prompt.js` | `WHISPER_PROMPT` (118 Whisper tokens), LLM glossary, reply language |

A new action in any module needs a line in `actions.json`; a test fails until it has one.

## Safety
- The whole sentence must fit a pattern. A second, looser try (up to 3 unknown words) exists only for harmless actions.
- Risky actions: a bent word or a half-heard name = Jarvis asks. Rights and the confirm button stay in the core.
- Heard (not typed) server changes and deletions get a button even if the action has none. Leaving the levels (deletes XP) always gets one.

## Measured
`node src/modules/assistant/eval/eval.js heldout|blind|blind2|tune|extra [-v]`

| Set | Orders: right action | Ordinary chat misread |
|---|---|---|
| Two fresh batches, first run: blind (before the loose pass) / blind2 (after it) | 59 of 102 (58%) / **82 of 106 (77%)** | 3 of 42 / **2 of 42** |
| Held-out 40% of the main set, never tuned on, but by the same author as the lexicon | 159 of 162 (98%) | 3 of 41 |

blind2 by language, first run: English 22/34, Egyptian 29/36, Franco 10/12, mixed 10/10, bent speech 11/14. **Expect about 3 of 4 new phrasings to work without the LLM.** What is not understood goes to the LLM, or gets "I do not understand that one yet". blind2 was used for a few last fixes afterwards, so its score today is higher and means less.

All sentences were written, not recorded: real microphones, accents and noise are untested.
