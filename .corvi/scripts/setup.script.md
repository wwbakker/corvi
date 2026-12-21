---
label: Set up the checkout
target: new
notify: on-failure
onCreate: true
---
cd {checkout} && bun run setup
