// Test child for child.ts: never answers. The parent must kill it at its timeout.
setInterval(() => undefined, 1000);
