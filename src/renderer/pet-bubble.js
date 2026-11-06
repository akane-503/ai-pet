(() => {
  const bubble = document.getElementById('bubble');
  const text = document.getElementById('text');
  const [label, amount, hint] = text.children;
  const handoff = document.getElementById('handoff-content');
  const heading = document.getElementById('handoff-heading');
  const detail = document.getElementById('handoff-detail');
  const textLines = [amount, label, hint];
  const handoffLines = [detail, heading];

  function fitAmount() {
    amount.style.removeProperty('font-size');
    amount.style.removeProperty('white-space');
    if (!amount.clientWidth || getComputedStyle(amount).whiteSpace !== 'nowrap') return;

    const available = amount.clientWidth;
    const natural = amount.scrollWidth;
    if (natural <= available) return;
    const fontSize = parseFloat(getComputedStyle(amount).fontSize);
    const numeric = /^[\d.,+\-−¥$€£%eE\s]+$/u.test(amount.textContent);
    const scale = Math.max(numeric ? 0 : 0.72, (available - 1) / natural);
    amount.style.fontSize = fontSize * scale + 'px';
    if (amount.scrollWidth > available) amount.style.whiteSpace = 'normal';
  }

  function fitLines(content, priority, budget) {
    const lines = priority.filter((element) => element.offsetHeight).map((element) => {
      const style = getComputedStyle(element);
      const height = parseFloat(style.lineHeight);
      return { element, height, count: Math.round(parseFloat(style.height) / height) };
    });
    // Keep the title and footer legible before using the remaining room for the body.
    let room = budget - parseFloat(getComputedStyle(content).height);
    for (const { height, count } of lines) room += (count - 1) * height;
    let truncated = false;
    for (const { element, height, count } of lines) {
      const limit = element === detail ? 3 : element === heading ? 2 : count;
      const visible = Math.min(count, limit, 1 + Math.max(0, Math.floor(room / height)));
      room -= (visible - 1) * height;
      if (visible < count) {
        element.style.setProperty('--bubble-lines', visible);
        truncated = true;
      }
    }
    if (content === text) {
      text.title = truncated ? Array.from(text.children, (line) => line.textContent).filter(Boolean).join('\n') : '';
    }
  }

  function fitBubble() {
    if (!bubble.classList.contains('open')) return;
    const isHandoff = bubble.classList.contains('handoff');
    const unit = bubble.clientWidth / 1026;
    const content = isHandoff ? handoff : text;
    const priority = isHandoff ? handoffLines : textLines;

    for (const element of priority) element.style.removeProperty('--bubble-lines');
    if (!isHandoff) fitAmount();
    // Usable heights inside each existing curve, in SVG viewBox units.
    const room = isHandoff ? 320
      : bubble.classList.contains('notice') ? 290
      : bubble.classList.contains('compact') ? 170 : 285;
    fitLines(content, priority, unit * room);
  }

  let frame = 0;
  function scheduleFit() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      fitBubble();
    });
  }

  new MutationObserver(scheduleFit).observe(bubble, {
    attributes: true, attributeFilter: ['class', 'hidden', 'src'],
    childList: true, characterData: true, subtree: true
  });
  new ResizeObserver(scheduleFit).observe(bubble);
  document.fonts.ready.then(scheduleFit);
})();
