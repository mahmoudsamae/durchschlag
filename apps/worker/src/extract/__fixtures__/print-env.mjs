// Test child for child.ts: prints the names of its environment variables. Must print an empty list.
process.stdout.write(JSON.stringify(Object.keys(process.env)));
