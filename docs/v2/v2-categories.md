# Changes to the existing categories

Move Cryptids out of SCIENTIFIC_PHENOMENON. Cryptids are folklore and sightings, not science. They fit better in CULTURAL_LORE, which leaves the scientific group more coherent (fringe science, accidents, unexplained phenomena).

Reconcile the two category lists first. Right now, “Lists of unusual deaths” is reachable through only one of your two paths. I’d pull the group definitions into one shared module (or generate the server copy from the client file at build time), so they can’t drift again. Separately, decide whether you want that category at all. Its members are list articles, not narratives, so they make weak cards. You may be better off crawling the linked individual articles or dropping it.

Check the weighting effect of your rotation. The flat DISCOVERY_TARGETS list is walked evenly by {group, category} pair, so a group with more categories gets more feed share. Historical (5) will outweigh Biographical (3), which could be unintentional. Either equalize the counts or weight deliberately.

Walk one level of subcategories. Many Wikipedia categories are thin at the top level but rich one level down. For example, “Unsolved problems in history” and “Archaeological mysteries” likely have useful children. This gives you more yield without new categories.

Add a subcategory-level variety guard. Your guard prevents three consecutive same-group cards, but three consecutive “Lost cities” cards inside HISTORICAL_MYSTERY would still feel repetitive.

# New categories to add to existing groups

## HISTORICAL_MYSTERY

Ghost ships, Phantom islands, Lost treasure
Unsolved codes, Undeciphered writing systems
Missing aircraft, Ghost towns

## SCIENTIFIC_PHENOMENON

Scientific hoaxes, Obsolete scientific theories
Unidentified sounds, Unexplained radio signals (Wow! signal, the Hum, and similar)
Mass psychogenic illness / Mass hysteria (arguably straddles this and CULTURAL_LORE)

## BIOGRAPHICAL_INTRIGUE

Feral children, Con artists, Defectors
Fugitives and escapees, People who faked their deaths
Last known survivors

## CULTURAL_LORE

Curses, Prophecies, Failed predictions
Superstitions, Cargo cults
Legendary creatures, which would absorb your relocated cryptids
New groups worth considering

## These would be new narrative groups, which means a new focusTag and display label:

- CRIME_AND_DECEPTION (“Crimes, Cons & Cover-ups”): unsolved murders, art forgeries, famous heists, literary and art forgery. Several of your existing categories (Impostors, Literary hoaxes) already pull in this direction, so this group could absorb them and make both groups tighter.
- DISASTERS_AND_FAILURES (“Disasters & Near-Misses”): engineering failures, industrial accidents, “what went wrong” articles. These tend to be strongly narrative, with a clear cause, a sequence and an aftermath.

## Things to watch
- Living-person handling: New biographical and crime categories (fugitives, con artists, unsolved murders) raise the living-person risk. Make sure the isBiography flag and ban logic apply to any new group that surfaces people.
- Title gates: Your backfill script has per-group title gates. New categories, especially list-heavy ones, will need the same filtering of “List of…” and disambiguation pages.
- Sensitivity: Crime and disaster categories can surface articles about recent real victims. Consider a recency cutoff or a sensitivity filter.
- Skip Conspiracy theories: It’s a tempting category, but it’s contentious and risks surfacing misinformation. If you do include it, the framing and gating need to be deliberate.