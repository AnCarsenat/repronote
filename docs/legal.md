# Legal notes: « Amis » and « Discussion »

Read on 2026-12-16 by an AI agent, from the sources below. **Not legal advice**:
it lists what was found, what was designed around it, and what is still open.

## Cryptology declaration (ANSSI)

repronote's encryption was declared to ANSSI (décret 2007-663, art. 3): **file no. 36294530**, attestation dated 22 December 2026 ([docs/anssi-attestation-36294530.pdf](anssi-attestation-36294530.pdf)). It covers supply, transfer, import and export. It stays valid for later versions **only while the cryptographic features stay the same** (AES-256-GCM, ECDH and Schnorr on secp256k1, HMAC-SHA256, SHA-256, TLS, as described in the declaration). Any change to them (new algorithm, new use of encryption) needs a new declaration first. It doesn't exempt from other export-control procedures (dual-use goods).

## What shaped the design

| Rule | Consequence here |
|---|---|
| DSA ([Regulation 2022/2065](https://eur-lex.europa.eu/eli/reg/2022/2065/oj)), recital 14: messaging between a finite number of people chosen by the sender is not an "online platform"; public groups and open channels can be; a group is public if people get in "without a human decision or selection of whom to grant access". | Closed groups of 60 at most, joined with a code someone chose to send. **Never** add a public directory, open groups, public invite links or suggestions of people. |
| Under-15 social network ban: struck down by the Conseil constitutionnel on 14 August 2026, before taking effect ([Hogan Lovells](https://www.hlc.com/fr/publications/reseaux-sociaux-interdits-aux-moins-de-15-ans)). A new bill is expected. | No age check today. Look again when a new text passes: its definition may mention chats. |
| GDPR: the [CNIL's app recommendation](https://www.cnil.fr/sites/cnil/files/2024-09/recommandation-applications-mobiles.pdf) (3.3) puts the publisher outside GDPR when the user decides, alone, and no third party can act on the data; it cites peer-to-peer "sans stockage ni transit via un serveur centralisé". | Grey area: we receive nothing, but relays do store (encrypted) messages and see IP addresses. So: opt-in twice (creator, then member), text only, 30 days, deletion that replaces the data on the relays, relays named in the app. |
| Consent of minors: under 15, a parent must agree too when processing relies on consent ([CNIL](https://www.cnil.fr/fr/recommandation-4-rechercher-le-consentement-dun-parent-pour-les-mineurs-de-moins-de-15-ans)). | Said on the screen before joining. Not verified (that would mean collecting ages). |
| Harassment, threats and insults are offences in private groups too. | Rules and the [3018](https://www.service-public.gouv.fr/particuliers/actualites/A16509) shown before joining and under the discussion; hide a person; the creator can take messages down and remove people; « Copier (preuve) ». |

## Limits to be honest about

- Nobody moderates, and we can't read or delete anything: only a group's creator can.
- Deleting asks the relays to replace or drop the message. A relay may keep a
  copy (encrypted), and members may have copied it.
- A school may have its own rules (règlement intérieur) on phones and messaging.
