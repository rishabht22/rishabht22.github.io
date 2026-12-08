// Renders \( \) and \[ \] in a note with KaTeX's auto-render, if it loaded.
if (typeof renderMathInElement === 'function') {
  renderMathInElement(document.querySelector('.note'), {
    delimiters: [
      { left: '\\[', right: '\\]', display: true },
      { left: '\\(', right: '\\)', display: false },
    ],
    throwOnError: false,
  });
}
