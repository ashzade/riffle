# Riffle — Product Requirements, V1

Draft for review · November 17, 2026 · Scope: anonymous web experience, product requirements only (technical design is a separate document)

## 1. Vision

Riffle is a destination for long-form, surprising knowledge, experienced as a swipe feed.

The best long-form writing on the web, from Wikipedia and similar open sources, is trapped in a reading format that doesn’t match how people browse. Riffle keeps the depth and changes the interface. Each topic is a deck of cards that opens with a narrative hook and unfolds into illustrated chapters, so people can fall into a story in seconds and keep going for as long as it holds them.

Riffle is a destination, not a gateway. A reader should be able to get the whole story without leaving, and every card credits where it came from.

## 2. Product principles

1. **The first card earns the next swipe.** The hook and its image are the product’s front door. Everything else depends on them.
2. **Content stands alone.** Readers should never need to leave to understand or trust what they’re reading.
3. **Surprising, never misleading.** Accuracy comes before sensation. Myths, legends and disputed claims are labeled as such.
4. **Credit is always visible.** Every card shows where its text and images came from.
5. **Zero friction.** Open a link and start scrolling. No sign-up, no paywall, no tutorial.
6. **Be honest about memory.** Without accounts, Riffle remembers things on this device only, and says so.

## 3. Who it’s for

**Curious Browsers** arrive from a shared link or a search and have a few minutes. They want something intriguing right now and will leave if the first two cards don’t hook them. Most V1 visitors are these people.

**Return Readers** come back several times a week because Riffle keeps surprising them. They save topics and follow related stories from one to the next. In V1 they are identified only by their device. Serving them better (sync, collections, reminders) comes later, once V1 shows they exist.

## 4. V1 goals and non-goals

### Goals

1. A first-time visitor sees a compelling first card within seconds and swipes through several topics.
2. Visitors discover the sideways swipe into a topic’s deck without being taught.
3. A meaningful share of visitors come back within a week on the same device.
4. Shared links always work and look great where they’re posted.

### Non-goals for V1

- Accounts, sign-in, or cross-device sync
- Onboarding flows or tours
- Push notifications or email
- Monetization
- Languages other than English
- Native apps (V1 is a mobile-first web app)
- Comments, social features, or user-submitted content
- Search and collections (see section 9)

## 5. V1 experience requirements

Priority key: **P0** means required to launch. **P1** means target for V1 if capacity allows, otherwise first after launch.

### 5.1 The feed

- **P0** Vertical snap scroll, one topic per screen. The feed feels endless.
- **P0** Variety: never three topics in a row from the same subject area or with the same visual feel. Mix eras, regions and kinds of story.
- **P0** Quality first: a new device sees the topics readers have responded to best. As the device engages, the feed leans gently toward subjects it enjoys, always keeping some deliberately different topics. This learning stays on the device and builds no personal profile.
- **P0** Thumbs-down removes a topic from the feed and nudges away from similar ones.
- **P1** A short “why you’re seeing this” label on topics chosen because of past interest.

### 5.1.1 Returning visitors (same device)

- **P0** Returning readers see topics added since their last visit first, then the regular feed.
- **P0** Riffle remembers seen topics and interest signals.
- **P1** A featured “Today’s topic” at the top of the feed, the same for everyone, as a daily reason to come back and a talking point.

### 5.2 The deck

- **P0** **Hook card:** around 45 words or fewer, in complete sentences, image-forward and written to make you want to swipe. It is the single most important card in the product.
- **P0** **Fact cards:** at least 5 per topic, usually 5–8, each with its own relevant image. If no relevant image exists, the card is a well-designed text card. An unrelated image is never used to fill the gap.
- **P0** Cards follow a narrative order (setup, turn, consequence) rather than a list of unrelated facts.
- **P0** Each card shows the topic title and the reader’s position in the deck.
- **P1** Video cards, only from sources whose terms allow embedding or reuse.

### 5.3 Going deeper without leaving

This is what makes Riffle a destination.

- **P0** **Keep reading:** at the end of the deck, and available throughout, the reader can extend the topic with further chapters from the same article, in the same card style. A reader who wants the whole story can get it inside Riffle.
- **P0** **Related topics:** at the end of every deck, 3–5 connected topics are one tap away, along with a clear way back to the feed. This is the rabbit hole, and in V1 it is the main way to follow a story from one topic to the next.
- **P0** A “View original article” link exists for trust and attribution. It is labeled as the source and is not a prominent call to action. Clicking it is not counted as success.

### 5.4 Sharing, feedback

**Share**

- **P0** Every topic has a permanent link that opens directly to that topic and then flows into the feed.
- **P0** Link previews (title, image, hook) look polished in messaging apps and social platforms, and are checked before launch.
- **P0** Links never break. If a topic is ever retired, the link lands on a friendly page that leads into the feed, never an error.
- **P0** Uses the phone’s native share sheet where available.

**Feedback**

- **P0** Thumbs-up and thumbs-down on every topic.

## 6. Content requirements

Content supply is the core of the product. A feed is only as good as what’s in it.

### 6.1 Sources

- Wikipedia is the primary source.
- Up to one or two additional sources at launch, and only if their reuse terms are clear and they meet the same quality bar.

### 6.2 Scale

- Launch with at least about 1,000 launch-ready topics (starting target), so a daily reader doesn’t see repeats for weeks.
- Add new topics every day. Topics are not rotated out. The archive only grows, so saved topics and shared links stay valid.

### 6.3 What qualifies as a topic

- **Intriguing:** a real story with a twist, mystery, reversal or surprising fact.
- **Substantial:** enough material for at least 5 strong cards, not a stub, list or disambiguation page.
- **Structural over celebrity:** favor events, phenomena, discoveries and enduring stories over celebrity chronology and gossip.
- **Living people:** biographies of living people are excluded in V1 to limit accuracy and privacy risk.
- **Sensitive subjects:** topics involving violence, atrocity or death may be included only with a content note and no graphic imagery.

### 6.4 Accuracy and trust

- Every topic is built from a specific, recorded version of its source article, so we can always show what a card was based on.
- Text appears as the source wrote it, with only the minimal edits needed for a card (trimming, removing citation marks, clarifying pronouns). 
- Myths, legends and disputed claims carry a visible label (for example, “Legend” or “Disputed”), so a reader never mistakes a tale for settled fact.

### 6.5 Images

- Only images with clear licenses that allow reuse. 
- Images must be relevant to the specific fact, sharp enough to look good full-screen, and never a logo, flag or icon unless they're the subject of the topic.
- Safe by default: exclude nudity, gore and graphic medical imagery.

## 7. Success metrics

### Topic funnel

Impression → hook viewed 3+ seconds → deck opened → deck completed → kept reading, followed a related topic, saved or shared.

The deck-open step is the most important to watch. If few readers swipe sideways, the depth is invisible, and no amount of good content will matter.

### Health metrics

- **Return:** Day-1 and Day-7 return rate by device. Note that this undercounts people who clear data or switch devices.
- **Depth of use:** topics per session, and sessions per week for returning devices.
- **Sharing loop:** share → link opened → visitor views at least 3 more topics.
- **Discovery:** percentage of first-time visitors who open a deck on their first topic. Starting hypothesis: at least 40%.
- **Speed:** time to first card (target in section 5.1).

### Quality guardrails

- Thumbs-down rate and report rate per 1,000 topics viewed
- Share of cards with a missing or broken image

### Privacy

Analytics use an anonymous device identifier only. No personal data and no advertising profiles. 

## 8. Deferred until after V1

Each item below is deliberately postponed. The note says what would bring it forward.

- **Accounts and cross-device sync.** Bring forward if lost saves become a common complaint or Day-7 returners are a large share of users.
- **Notifications or a daily email.** Bring forward once Today’s topic shows people respond to a daily hook.
- **Trail mode and a fuller Saved library** (search, collections, export). Bring forward as Return Readers emerge in the data.
- **Monetization.** The choice of license and source terms should still be made with eventual commercial use in mind.

## 10. Risks and open questions

### Risks
- **Hook quality:** if the first card and image don’t land, nothing else matters. This deserves ongoing testing, not a one-time design.
- **Content supply:** reaching and maintaining the launch catalog at good quality needs a realistic plan and enough review capacity.
- **Accuracy of surprising material:** stories chosen for how surprising they are are also more likely to be myths or contested. The labeling and review requirements exist for this reason.
- **Differentiation:** other products also turn Wikipedia into a feed. Riffle’s edge is the deck format, curation quality and rich per-card media, so those must be visibly better.
- **Wikimedia relationship:** at scale, we’ll need a sustainable way to access and credit the content, and a relationship that is good-faith.

## Appendix: how this differs from the current build

The current implementation already covers much of the feed, deck, media and sharing experience. The technical design should reconcile these differences:

- Source and article clicks no longer count toward success, and no longer boost ranking.
- The rotating pool of about 150 topics becomes a permanent, growing archive of at least about 1,000, so saved topics and shared links never expire.
- “Keep reading” must be able to carry a reader through the whole article, and single-card items must lead somewhere.
- Dwell time is no longer deliberately ignored. It is a primary engagement signal.
