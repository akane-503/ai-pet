(() => {
  const bubble = document.getElementById('bubble');
  const text = document.getElementById('text');
  const amount = document.getElementById('l2');
  const handoff = document.getElementById('handoff-content');
  const detail = document.getElementById('handoff-detail');

  function fitAmount() {
    amount.style.removeProperty('font-size');
    amount.style.removeProperty('white-space');
    if (!amount.clientWidth || getComputedStyle(amount).whiteSpace !== 'nowrap') return;

    const available = amount.clientWidth;
    const natural = amount.scrollWidth;
    if (natural <= available) return;
    const fontSize = parseFloat(getComputedStyle(amount).fontSize);
    const scale = Math.max(0.72, (available - 1) / natural);
    amount.style.fontSize = fontSize * scale + 'px';
    if (amount.scrollWidth > available) amount.style.whiteSpace = 'normal';
  }

  function fitBubble() {
    if (!bubble.classList.contains('open')) return;
    const isHandoff = bubble.classList.contains('handoff');
    const compact = bubble.classList.contains('compact');
    const unit = bubble.clientWidth / 1026;
    fitAmount();
    const content = isHandoff ? handoff : text;
    let height = content.scrollHeight;
    if (isHandoff) {
      // The tall cloud may already have made the detail scroll. Include its
      // preferred three-line size so successive progress updates stay stable.
      const detailLimit = parseFloat(getComputedStyle(detail).lineHeight) * 3;
      height += Math.max(0, Math.min(detailLimit, detail.scrollHeight) - detail.clientHeight);
    }
    bubble.classList.toggle('tall', height > unit * (compact ? 200 : 245));
  }

  let frame = 0;
  function scheduleFit() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      fitBubble();
    });
  }

  const observer = new MutationObserver((records) => {
    if (records.some((record) => {
      if (record.target !== bubble || record.attributeName !== 'class') return true;
      const withoutTall = (value) => value.trim().split(/\s+/).filter((name) => name !== 'tall').join(' ');
      return withoutTall(record.oldValue) !== withoutTall(bubble.className);
    })) scheduleFit();
  });
  observer.observe(bubble, {
    attributes: true, attributeFilter: ['class', 'hidden', 'src'], attributeOldValue: true,
    childList: true, characterData: true, subtree: true
  });
  new ResizeObserver(scheduleFit).observe(bubble);
  document.fonts.ready.then(scheduleFit);
})();
