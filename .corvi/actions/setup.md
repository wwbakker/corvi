---
label: Set up the checkout
kind: command
target: new
notify: on-failure
onCreate: true
---
cd {checkout} && bun run setup
