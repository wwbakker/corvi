/**
 * Every text of every built-in that is copied into the user's files, by the SHA-256 of the file,
 * oldest first and the one that ships now included. A copy with one of these hashes was never
 * edited, so `builtinCopies.ts` brings it up to date; any other text is the user's.
 *
 * Changing a shipped file means appending its new hash here: `test/shippedTexts.test.ts` fails until
 * it is listed, and prints it. Never replace or remove a hash that has shipped: untouched copies of
 * that text would stop being updated.
 */
import type { BuiltinCopyKind } from "@corvi/contracts/config";

export const SHIPPED_TEXTS: Readonly<
  Record<BuiltinCopyKind, Readonly<Partial<Record<string, readonly string[]>>>>
> = {
  actions: {
    brief: [
      "43458547bad9fcf54910a75b5f75aee4f08b675b6f310d88b76c8e7f9970b58b",
      "4c3921654388291eec2e9e86087d141c621f1d91f4a472d348d211c77590f070",
    ],
    workflow: [
      "35d9397d4894da6a88fae1b3c51c450d6690d74193368b63ef359981ea906e95",
      "630dec4f02c65207044953edb0fd8e49b4ecc0fb8d0bec98115b14387e0493cb",
      "4313a085a9f60a06e6fa1654bfc1077d2f6dc68a13c5b8ae846211b9fbfaa2bf",
    ],
  },
  "workflow-templates": {
    feature: [
      "beafed50696e0f6b8dc5e329d0b87ecf08ff3dceafbed7c90e2398969e78da60",
      "0c3a6a2da27228a4b9ebe28211feaf99fd98c60c27ab02cbcf8b389bf098dfaa",
      "658532d6433326babbde7ae46579d0983b7528642b555a167026d9703f091a0c",
    ],
  },
  "workflow-steps": {
    "agent-review": [
      "6aa0ce202c1c849757dd03d879c339d0c6a441044cc3ce4ddb511e17eceb9d3a",
      "5287e64b55fe038cf5b1abfbb87a7a7d76a494f525023ee84a27c2a4658f9bcb",
      "961be848bed11400e3622e39547e63a16bc5ab1bb0bf4c595cf6b12bf743990f",
      "f0e8214cee1afa71c666aec77f75ec0ffc8ae5efdc92ff5bc34e200afd4a2c00",
      "d322a8b37a8ea429d17923a9710d1074ed448db7ac23de60ee7456d1b321f760",
      "806525e46d872a4d28f233c8829b83e8412bf75cca5d5aa4756757044c3ee85a",
      "1195c485d6962b7ff60aeade06fe76aa23b535441a9a7f14b6792c5456482647",
      "27f973403ce0ea68156f1163afc509739eb51e5c6ef70422b5e6a50e07ee78c7",
    ],
    "commit-pr-checks": [
      "f9c6d79f987cada79880e6fac5b7956cfb20efabd38c372572e0c1b8c8b52cb0",
      "8932b0a33a96a0f0dfedb845ddd9ca52e0b3275fc9fc8afe666dec32535c95b7",
      "143f73995d9ef15ee4147076094eb84fda88a249576f11b01122e25104b1f1e3",
      "53ca4521611ac770c21fc0ddb41e64e272f454bd5adc7cb658f88c02e06c935e",
      "646ee28286c89efacfbc95a39f51f0e09bcee2cb636cc6a7d3055c1123f0924c",
      "4a0c26f5a888245b0dc1e4ae92582575cc1918c6abba4ede9b8eb8a2b227ee39",
    ],
    "human-review": [
      "b28bf79c6b5b249fe7b12354ef335b7496b48cea53d189e0880879a9e5f5b528",
      "ef5c7be79cd67cfde49716b171a7a53dc3fe98ba8309e758f2bbb6e229f914f5",
    ],
    implement: [
      "4949c6fad0115e3ba6e30a5759727912631164be56ec8ff4e97b626b37e720de",
      "8b68e4d6f3eb4bde179e1e45b9d3355aba2fead7d409bc7803c34f60cc376c31",
    ],
    new: ["2f75613d940c7def189c035608496bc265de7539c63c2f35c4a3284f7869e964"],
    plan: [
      "bdf82f57f5733291b032898b06bd4186f3f64641c8d559a75de485e36601fb3e",
      "54f395591a3ce3dd4c680fba3554cfae9d09f272a2d397ea8ca845a84808fa3d",
      "37271e492d553a31434dd240afce79b9003fb5e34f7abea8af1bc90a63c29413",
      "23bef83eb7b84871b40b300191e8ef3e3096a6dc4a11da15f234aeeea6520f60",
      "ad1bec785974f8f6ea9c46177e961f6300d90b8e7355af815c3727b571612ce6",
    ],
  },
  subagents: {
    reviewer: ["077291daffc3d2ed665f9be414f33461a77cee4c017ee57a73a832c2a582c952"],
  },
};
