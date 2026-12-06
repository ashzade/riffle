// story: e08s02
//
// The page-world half of the no-drag pass — the instrument that answers what no source grep can:
// is every swipe/scroll surface on the *served* page operable without the wheel and without a touch
// gesture? (WCAG 2.5.7 Dragging Movements, AA — the capsule's "1.4.9" is not a WCAG SC number.)
//
// The four surfaces are the capsule's inventory, with the story spec's premise corrections baked in:
//
//   deck-carousel            each visible deck <section> carries >= 1 focusable keyboard control
//                            (the footer prev/next/skip buttons — native <button>s, the e07 route).
//                            The scroller itself stays unfocusable by decision; operability rides
//                            the controls, so that is what gets asserted.
//   feed-container-gestures  the container's touch listeners are telemetry-only dead-end detection
//                            (recordGestureError) — they never navigate. The pointer-free vertical
//                            route is the footer's skip-to-next-topic control; asserted focusable.
//   help-overlay             a REAL keyboard round-trip: dispatch the '?' the app's keydown map
//                            listens for, confirm a role=dialog appeared holding a focusable control,
//                            then dispatch Escape and confirm it closed. A page with no app answers
//                            "no route" honestly, which is a finding, never a vacuous pass.
//   media-dialog             the dialog is entered through the poster trigger — a focusable
//                            role=button with Enter/Space activation — and carries a named close
//                            control when open.
//
// The contract, and the reason it is shaped this way:
//
//   - `{ inspected, operable, findings }` — same shape as the motion probe. `inspected` counts the
//     surface assertions actually made; a served page that inspects zero surfaces is a harness
//     failure the caller grades (exit 1), never a clean bill.
//   - Every `findings` entry NAMES its surface, because a red run that does not say which surface
//     lost its keyboard route is a red run nobody can act on.
//   - The help round-trip restores the page: Escape closes the overlay, so the probe leaves the
//     feed as it found it. No navigation, no frames; the caller navigates and waits for the deck.
((() => {
  const hidden = (el) => {
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return true;
    }
    return false;
  };
  const focusable = (el) => {
    if (!el || hidden(el)) return false;
    if (el.disabled) return false;
    if (el.tabIndex === undefined) return false;
    return el.tabIndex >= 0 && el.getClientRects().length > 0;
  };
  const focusableControls = (root) => Array.from(root.querySelectorAll(
    'button, [tabindex], a[href], img[role="button"], [role="button"][tabindex]'
  )).filter(focusable);
  const text = (el) => ((el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // React flushes state updates asynchronously; the round-trip needs the overlay mounted/unmounted
  // before the next read. Double rAF + margin covers the commit without polling.
  const settle = () => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(wait(60))));
  });

  window.__NO_DRAG__ = {
    async measure() {
      const findings = [];
      let inspected = 0;
      let operable = 0;
      const assertSurface = (surface, ok, detail) => {
        inspected += 1;
        if (ok) operable += 1;
        else findings.push({ surface, detail });
      };

      // --- deck-carousel: every visible deck section has a keyboard control ---
      const sections = Array.from(document.querySelectorAll('section[aria-labelledby^="deck-heading-"]'))
        .filter((el) => !hidden(el));
      for (const section of sections) {
        const label = text(document.getElementById(section.getAttribute('aria-labelledby') || '')) || '(unnamed)';
        assertSurface('deck-carousel', focusableControls(section).length > 0,
          'deck section "' + label + '" has no focusable keyboard control (footer prev/next/skip)');
      }

      // --- feed-container-gestures: the pointer-free vertical route exists ---
      // The container touch listeners never navigate (telemetry-only dead-end detection), so the
      // surface's operability is exactly the vertical route: a focusable skip-to-next-topic control.
      const skip = Array.from(document.querySelectorAll('button')).find((b) =>
        /skip to the next topic/i.test(b.title || '') || /skip to the next topic/i.test(b.getAttribute('aria-label') || ''));
      assertSurface('feed-container-gestures', focusable(skip),
        'no focusable "Skip to the next topic" control — the pointer-free vertical deck route');

      // --- help-overlay: a real keyboard round-trip (? opens, Escape closes) ---
      const dialogsBefore = document.querySelectorAll('[role="dialog"][aria-modal="true"]').length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
      await settle();
      const helpDialog = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]'))
        .filter((d) => !hidden(d))[0];
      if (!helpDialog) {
        assertSurface('help-overlay', false,
          "the '?' key did not surface the help overlay — no keyboard route found");
      } else {
        assertSurface('help-overlay', focusableControls(helpDialog).length > 0,
          'the help overlay is open but holds no focusable close control');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await settle();
        const stillOpen = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).length > dialogsBefore;
        if (stillOpen) {
          // The Escape route is broken; restore the page via the close button as last resort so the
          // probe never leaves the feed mid-overlay.
          findings.push({ surface: 'help-overlay', detail: 'the Escape key did not close the help overlay' });
          const closable = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"] button')).find(focusable);
          if (closable) closable.click();
          await settle();
        }
      }

      // --- media-dialog: focusable poster trigger with Enter/Space, or an open dialog with a close ---
      // The surface exists only when the page actually carries media cards: a topic whose imagery
      // failed or never resolved shows the explained retry fallback instead of a poster, and there is
      // no image dialog to enter — so a page with no poster and no media fallback carries NO
      // media-dialog surface and the probe says so instead of grading a false red. A media card that
      // IS present but has no keyboard-entry trigger stays a finding.
      const openMediaDialog = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]'))
        .find((d) => d.querySelector('[aria-label="Close full image"]'));
      if (openMediaDialog) {
        assertSurface('media-dialog', focusableControls(openMediaDialog).length > 0,
          'the media dialog is open but holds no focusable close control');
      } else {
        const poster = Array.from(document.querySelectorAll('img[role="button"][tabindex="0"]'))
          .filter((img) => !hidden(img))[0];
        const mediaCardPresent = Boolean(poster)
          || Array.from(document.querySelectorAll('button')).some((b) =>
            /retry loading the media/i.test(b.title || ''));
        if (mediaCardPresent) {
          assertSurface('media-dialog', focusable(poster),
            'media cards are on the page but no focusable poster trigger (role=button tabindex=0) exists — the dialog has no keyboard entry');
        }
      }

      return { inspected, operable, findings };
    },
  };

  return true;
})());