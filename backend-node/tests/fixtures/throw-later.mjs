// Loaded with `node --import` by a test. It makes an uncaught error after the server starts.
setTimeout(() => {
  throw new Error("Test error");
}, 300);
