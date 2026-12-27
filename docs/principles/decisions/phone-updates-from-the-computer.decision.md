---
summary: "The phone gets its updates from the Corvi it is paired with, which builds them; another build means an update."
from:
  - id: simplicity
    because: "The computer that has the source, the tools and the signing key is also the one the phone already reaches, so there is no release to make and no other place to look."
  - id: joy-and-craft
    because: "Updating Corvi updates the phone with one tap: no cable and no command."
context: >
  The app is in no store, and each user builds and signs their own. Android lets an app replace itself once
  the user allowed it. Google's verification of developers does not cover such installs everywhere yet; it is
  to do so from 2027.
reviewed: 2026-12-27
---

| Decision | Reason and boundary |
| --- | --- |
| An app is named by a hash of its sources, and a phone updates to any other name than its own | Nobody has to raise a number. Going back to an older branch works too, which a rising version code would refuse. |
| The server offers the app only when it was built from the checkout it runs, before it started | The app and the API it speaks move together. |
| The Android build is the last step of an update, and may fail | A missing or broken Android tool must not keep the computer on an old version. |
| Only the first install needs USB | A new phone has no Corvi yet that could install one, and is not paired. |
| The key stays the one every checkout on the computer shares | Another key would make each user uninstall the app and pair again. |

If Android starts to refuse these installs, look again at registering as a developer or at a store.
