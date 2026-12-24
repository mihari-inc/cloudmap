# Recorded `hcl2json` output

One file per `.tf` file of `fixtures/hcl/`, named `<file>.json`, holding the JSON
[`hcl2json`](https://github.com/tmccombs/hcl2json) writes for it.

They exist so the whole HCL import path can be tested **without ever downloading or
executing a third-party binary**: the suite writes a three-line stub that `cat`s the
recorded document for the file it was handed, and everything downstream — the blueprint
seed, the unresolved records, the refusal of an unverified tool — runs against it.

Re-record by running the real tool once, by hand:

```sh
hcl2json fixtures/hcl/main.tf > fixtures/hcl/recorded/main.tf.json
```
