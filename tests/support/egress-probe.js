// Things a page does that the Sentry SDK records, in the forms it records them: console
// lines, clicks on named elements, route changes, requests and errors. telemetry-egress.spec.js
// serves this from the app's own origin, so that an error here is the page's own (Chromium
// raises no `unhandledrejection` for a script the test evaluates), and sets `window.egressData`
// first. All of it is invented.
(async () => {
  const data = window.egressData;
  const pause = (ms) => new Promise((later) => setTimeout(later, ms));
  const encoded = (text) => encodeURIComponent(text);

  console.log('search ran', { query: data.logged });
  console.warn('could not save', new Error(`quota exceeded for ${data.logged}`));
  console.error('failed to open', { title: data.noteTitle });

  // Elements named after something of the user's, then clicked and typed into.
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('aria-label', `Remove ${data.fileName}`);
  button.title = data.person;
  button.textContent = '×';
  const image = document.createElement('img');
  image.alt = data.noteTitle;
  const field = document.createElement('input');
  field.name = 'search';
  document.body.append(button, image, field);
  button.click();
  image.click();
  field.dispatchEvent(new KeyboardEvent('keypress', { key: 'a', bubbles: true }));

  // A route change and requests, query strings and all.
  history.pushState(null, '', `/shelf?search=${encoded(data.routed)}#${data.anchor}`);
  await fetch(`/api/search?q=${encoded(data.requested)}`);
  await new Promise((done) => {
    const request = new XMLHttpRequest();
    request.open('GET', `/api/search?q=${encoded(data.requested)}`);
    request.onloadend = done;
    request.send();
  });

  // An error from a script written into the page (the spec adds one to the HTML): its stack
  // names the page it arrived on, query and all.
  document.dispatchEvent(new Event('egress:inline'));

  // An error nobody catches, whose message quotes an address.
  setTimeout(() => {
    throw new Error(`uncaught: GET ${location.origin}/find?q=${encoded(data.quoted)} failed`);
  });
  await pause(100);

  // The two ways the SDK itself copies data into an event. A listener that throws is reported
  // with its arguments, and an element among them is written out with its attributes.
  button.addEventListener('ci:open', () => {
    throw new Error('listener failed');
  });
  button.dispatchEvent(new CustomEvent('ci:open', { detail: { title: data.noteTitle } }));
  // Later: for a moment after a listener has thrown, the SDK ignores global errors.
  await pause(100);
  // A rejected plain object is reported with its contents.
  Promise.reject({ answer: data.answer });

  window.egressDone = true;
})();
