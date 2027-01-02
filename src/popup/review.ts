import { CLEARCHOICE_REVIEW_LIST, CLEARCHOICE_REVIEW_MARK, CLEARCHOICE_REVIEW_DELETE, CLEARCHOICE_REVIEW_RETENTION, isReviewListResponse, isRestoreResponse } from '../shared/messages';
import type { ReviewItem, ReviewListResponse } from '../shared/messages';

type ReviewFilter = 'all' | 'needs-review' | 'reviewed';

export function mountReview(
  root: HTMLElement,
  reviewAsSubscription?: (item: ReviewItem, control: HTMLButtonElement) => void,
  invalidateSuggestion?: () => void,
  options?: {
    retentionRoot?: HTMLElement;
    onCountsChange?: (needsReviewCount: number, total: number) => void;
  },
): { refresh: () => Promise<void> } {
  root.innerHTML = `<section aria-labelledby="review-heading" class="cc-tabpanel">
    <div class="cc-section-head">
      <div>
        <h2 id="review-heading">Saved history</h2>
        <p class="cc-muted">Local observations only — not confirmed subscriptions or live page status.</p>
      </div>
      <button type="button" data-action="review-refresh" class="cc-btn-ghost">Refresh</button>
    </div>
    <p data-review-count class="cc-status-line">Review count unavailable.</p>
    <div class="cc-filters" role="group" aria-label="Filter observations">
      <button type="button" class="cc-filter-btn" data-review-filter="all" aria-pressed="true">All</button>
      <button type="button" class="cc-filter-btn" data-review-filter="needs-review" aria-pressed="false">Needs review</button>
      <button type="button" class="cc-filter-btn" data-review-filter="reviewed" aria-pressed="false">Reviewed</button>
    </div>
    <p data-review-status role="status" aria-live="polite" class="cc-muted">Loading local history…</p>
    <div data-review-empty class="cc-empty" hidden>
      <strong>No saved observations yet</strong>
      <span>Recurring-charge and selected-option notices from web checkouts appear here for review.</span>
    </div>
    <ol data-review-items class="cc-list-reset"></ol>
    <nav aria-label="Review history pages" class="cc-pagination" hidden>
      <button type="button" data-action="review-previous" disabled>Previous</button>
      <button type="button" data-action="review-next" disabled>Next</button>
    </nav>
  </section>`;

  const retentionHost = options?.retentionRoot ?? root.querySelector('section')!;
  const retentionBlock = document.createElement('div');
  retentionBlock.className = 'cc-details-body';
  retentionBlock.innerHTML = `
    <label for="review-retention">Keep local observations
      <span class="cc-field-hint">Expiry uses the latest-seen date. Shorter retention may permanently remove older items.</span>
    </label>
    <select id="review-retention" data-review-retention disabled>
      <option value="7">7 days</option>
      <option value="30">30 days</option>
      <option value="90">90 days</option>
      <option value="never">Never expire</option>
    </select>
    <p class="cc-muted">Marking reviewed does not confirm a subscription. Turning detection off does not delete history.</p>
    <p data-retention-status role="status" aria-live="polite" class="cc-muted"></p>
    <div data-retention-confirmation></div>`;
  retentionHost.append(retentionBlock);

  const count = root.querySelector<HTMLElement>('[data-review-count]')!;
  const status = root.querySelector<HTMLElement>('[data-review-status]')!;
  const emptyState = root.querySelector<HTMLElement>('[data-review-empty]')!;
  const list = root.querySelector<HTMLOListElement>('[data-review-items]')!;
  const previous = root.querySelector<HTMLButtonElement>('[data-action="review-previous"]')!;
  const next = root.querySelector<HTMLButtonElement>('[data-action="review-next"]')!;
  const pagination = root.querySelector<HTMLElement>('nav[aria-label="Review history pages"]')!;
  const retention = retentionBlock.querySelector<HTMLSelectElement>('[data-review-retention]')!;
  const retentionStatus = retentionBlock.querySelector<HTMLElement>('[data-retention-status]')!;
  const retentionConfirmation = retentionBlock.querySelector<HTMLElement>('[data-retention-confirmation]')!;
  const refreshButton = root.querySelector<HTMLButtonElement>('[data-action="review-refresh"]')!;
  const filterButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-review-filter]'));

  let mutating = false;
  let loading = false;
  let confirmedPolicy: ReviewListResponse['retentionPolicy'] | undefined;
  let refreshPending = false;
  let revision = 0;
  let activeFilter: ReviewFilter = 'all';
  let snapshot: ReviewListResponse | undefined;

  function controls(): void {
    root.querySelector('section')!.setAttribute('aria-busy', String(mutating || loading));
    refreshButton.disabled = mutating;
    retention.disabled = mutating || !snapshot;
    previous.disabled = mutating || !snapshot || snapshot.offset === 0;
    next.disabled = mutating || !snapshot || snapshot.offset + snapshot.findings.length >= snapshot.total;
    for (const control of root.querySelectorAll<HTMLButtonElement>('[data-review-mutation]')) {
      control.disabled = mutating || control.dataset.reviewed === 'true';
    }
  }

  async function mutate(message: Record<string, unknown>): Promise<void> {
    if (mutating || !snapshot) return;
    const returnFocus = list.contains(document.activeElement);
    mutating = true;
    revision++;
    controls();
    const isRetentionMutation = message.type === CLEARCHOICE_REVIEW_RETENTION;
    status.textContent = 'Saving history change…';
    if (isRetentionMutation) retentionStatus.textContent = 'Saving retention setting…';
    try {
      const response: unknown = await chrome.runtime.sendMessage(message);
      if (!isRestoreResponse(response) || !response.ok) throw new Error('Mutation failed');
      await load(0);
      if (isRetentionMutation) retentionStatus.textContent = 'Retention setting saved.';
    } catch {
      if (snapshot) retention.value = String(snapshot.retentionPolicy);
      status.textContent = 'Could not save history change. Displayed records are unchanged; refresh to check.';
      if (isRetentionMutation) retentionStatus.textContent = 'Could not save retention setting. Previous policy remains active.';
    } finally {
      mutating = false;
      controls();
      if (refreshPending) { refreshPending = false; await load(0); }
      if (returnFocus && document.activeElement === document.body) refreshButton.focus();
    }
  }

  function renderItem(item: ReviewItem): HTMLElement {
    const row = document.createElement('li');
    row.className = 'cc-item-card';
    row.dataset.reviewId = item.id;

    const head = document.createElement('div');
    head.className = 'cc-review-row-head';

    const dot = document.createElement('span');
    dot.className = 'cc-row-dot';
    dot.dataset.tone = item.status === 'needs-review' ? 'warn' : 'info';
    dot.setAttribute('aria-hidden', 'true');

    const textWrap = document.createElement('div');
    textWrap.className = 'cc-review-row-text';
    const heading = document.createElement('h3');
    heading.textContent = item.origin;
    const sub = document.createElement('span');
    sub.className = 'cc-review-row-sub';
    sub.textContent = item.screenedExcerpt;
    textWrap.append(heading, sub);

    const iconActions = document.createElement('div');
    iconActions.className = 'cc-review-icons';

    const confirmBox = document.createElement('div');
    confirmBox.hidden = true;

    const mark = document.createElement('button');
    mark.type = 'button';
    mark.className = 'cc-icon-btn';
    mark.dataset.action = 'review-mark';
    mark.dataset.reviewMutation = '';
    mark.dataset.reviewed = String(item.status === 'reviewed');
    const markSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    markSvg.setAttribute('width', '15');
    markSvg.setAttribute('height', '15');
    markSvg.setAttribute('viewBox', '0 0 16 16');
    markSvg.setAttribute('fill', 'none');
    markSvg.setAttribute('aria-hidden', 'true');
    const markPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    markPath.setAttribute('d', 'M3.2 8.2L6.4 11.4L12.8 4.8');
    markPath.setAttribute('stroke', 'currentColor');
    markPath.setAttribute('stroke-width', '1.7');
    markPath.setAttribute('stroke-linecap', 'round');
    markPath.setAttribute('stroke-linejoin', 'round');
    markSvg.append(markPath);
    mark.append(markSvg);
    mark.setAttribute('aria-label', `Mark observation ${item.id} from ${item.origin} reviewed`);
    mark.title = item.status === 'reviewed' ? 'Reviewed' : 'Mark reviewed';
    mark.addEventListener('click', () => { void mutate({ type: CLEARCHOICE_REVIEW_MARK, version: 1, id: item.id }); });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'cc-icon-btn';
    remove.dataset.action = 'review-delete';
    remove.dataset.reviewMutation = '';
    const removeSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    removeSvg.setAttribute('width', '15');
    removeSvg.setAttribute('height', '15');
    removeSvg.setAttribute('viewBox', '0 0 16 16');
    removeSvg.setAttribute('fill', 'none');
    removeSvg.setAttribute('aria-hidden', 'true');
    const removePath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    removePath.setAttribute('d', 'M4.2 4.2L11.8 11.8M11.8 4.2L4.2 11.8');
    removePath.setAttribute('stroke', 'currentColor');
    removePath.setAttribute('stroke-width', '1.7');
    removePath.setAttribute('stroke-linecap', 'round');
    removeSvg.append(removePath);
    remove.append(removeSvg);
    remove.setAttribute('aria-label', `Delete observation ${item.id} from ${item.origin}`);
    remove.title = 'Delete';
    remove.addEventListener('click', () => {
      if (mutating) return;
      confirmBox.hidden = false;
      confirmBox.className = 'cc-inline-confirm';
      confirmBox.setAttribute('role', 'group');
      confirmBox.setAttribute('aria-label', `Confirm delete for ${item.origin}`);
      confirmBox.replaceChildren();
      const prompt = document.createElement('p');
      prompt.textContent = `Permanently delete this observation from ${item.origin}?`;
      const btnRow = document.createElement('div');
      btnRow.className = 'cc-btn-row';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.dataset.action = 'review-delete-cancel';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => {
        confirmBox.hidden = true;
        confirmBox.replaceChildren();
        remove.focus();
      });
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.dataset.action = 'review-delete-confirm';
      okBtn.textContent = 'Delete permanently';
      okBtn.addEventListener('click', () => {
        if (!mutating) void mutate({ type: CLEARCHOICE_REVIEW_DELETE, version: 1, id: item.id });
      });
      btnRow.append(cancelBtn, okBtn);
      confirmBox.append(prompt, btnRow);
      cancelBtn.focus();
    });

    iconActions.append(mark, remove);
    head.append(dot, textWrap, iconActions);

    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = item.status === 'needs-review' ? 'Needs review · Details' : 'Reviewed · Details';
    const body = document.createElement('div');
    body.className = 'cc-details-body';
    const meta = document.createElement('div');
    meta.className = 'cc-item-meta';
    const stateTag = document.createElement('span');
    stateTag.className = item.status === 'needs-review' ? 'cc-tag cc-tag-warn' : 'cc-tag cc-tag-accent';
    stateTag.textContent = item.status === 'needs-review' ? 'Needs review' : 'Reviewed';
    const signalTag = document.createElement('span');
    signalTag.className = 'cc-tag';
    signalTag.textContent = item.kind === 'recurring-charge' ? 'Recurring charge' : 'Selected paid option';
    meta.append(stateTag, signalTag);
    const diagnostic = document.createElement('p');
    diagnostic.textContent = `ID: ${item.id} · ${item.kind} (${item.reason})`;
    body.append(meta, diagnostic);
    for (const [label, instant] of [['First seen', item.firstSeen], ['Latest seen', item.latestSeen]]) {
      const paragraph = document.createElement('p');
      const time = document.createElement('time');
      time.dateTime = instant;
      time.textContent = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(instant));
      paragraph.append(`${label}: `, time);
      body.append(paragraph);
    }
    const actions = document.createElement('div');
    actions.className = 'cc-btn-row';
    const confirmSub = document.createElement('button');
    confirmSub.type = 'button';
    confirmSub.dataset.action = 'review-as-subscription';
    confirmSub.dataset.reviewMutation = '';
    confirmSub.textContent = 'Save subscription';
    confirmSub.setAttribute('aria-label', `Review observation ${item.id} from ${item.origin} as subscription`);
    confirmSub.addEventListener('click', () => { if (!mutating && row.isConnected) reviewAsSubscription?.(item, confirmSub); });
    actions.append(confirmSub);
    body.append(actions);
    details.append(summary, body);

    row.append(head, details, confirmBox);
    return row;
  }

  function renderList(): void {
    if (!snapshot) return;
    const filtered = activeFilter === 'all'
      ? snapshot.findings
      : snapshot.findings.filter((entry) => entry.status === activeFilter);
    list.start = snapshot.offset + 1;
    list.replaceChildren(...filtered.map(renderItem));
    emptyState.hidden = snapshot.total !== 0;
    if (snapshot.total === 0) {
      status.textContent = 'No retained observations.';
    } else if (filtered.length === 0) {
      status.textContent = `No ${activeFilter === 'needs-review' ? 'unreviewed' : 'reviewed'} observations on this page.`;
    } else if (activeFilter !== 'all') {
      status.textContent = `Showing ${filtered.length} matching item${filtered.length === 1 ? '' : 's'} on this page (${snapshot.total} total retained).`;
    } else {
      status.textContent = `Showing ${snapshot.offset + 1}–${snapshot.offset + snapshot.findings.length} of ${snapshot.total} retained observations.`;
    }
    controls();
  }

  async function load(offset: number): Promise<void> {
    invalidateSuggestion?.();
    const current = ++revision;
    loading = true;
    retentionConfirmation.replaceChildren();
    snapshot = undefined;
    if (confirmedPolicy === undefined) retention.selectedIndex = -1;
    controls();
    count.textContent = 'Refreshing review count…';
    status.textContent = 'Loading local history…';
    emptyState.hidden = true;
    list.replaceChildren();
    try {
      const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_REVIEW_LIST, version: 1, offset, limit: 100 });
      if (current !== revision) return;
      if (!isReviewListResponse(response) || response.offset !== offset
        || response.findings.length !== Math.min(100, Math.max(0, response.total - offset))) {
        throw new Error('Invalid history response');
      }
      if (response.total > 0 && offset >= response.total) { await load(0); return; }
      snapshot = response;
      confirmedPolicy = response.retentionPolicy;
      loading = false;
      count.textContent = `${response.needsReviewCount} observation${response.needsReviewCount === 1 ? '' : 's'} ${response.needsReviewCount === 1 ? 'needs' : 'need'} review.`;
      options?.onCountsChange?.(response.needsReviewCount, response.total);
      retention.value = String(response.retentionPolicy);
      pagination.hidden = response.total === 0;
      renderList();
    } catch {
      if (current !== revision) return;
      loading = false;
      count.textContent = 'Review count unavailable.';
      status.textContent = 'Could not load local history. Try refreshing.';
      options?.onCountsChange?.(0, 0);
      controls();
    }
  }

  for (const filterBtn of filterButtons) {
    filterBtn.addEventListener('click', () => {
      const nextFilter = filterBtn.dataset.reviewFilter as ReviewFilter;
      activeFilter = nextFilter;
      for (const btn of filterButtons) btn.setAttribute('aria-pressed', String(btn === filterBtn));
      renderList();
    });
  }

  const refresh = async () => {
    if (mutating) { refreshPending = true; return; }
    await load(0);
  };

  retention.addEventListener('change', () => {
    if (mutating || !snapshot) return;
    const policy = retention.value === 'never' ? 'never' : Number(retention.value);
    retention.value = String(snapshot.retentionPolicy);
    if (policy === 7 || policy === 30 || policy === 90 || policy === 'never') {
      retentionConfirmation.replaceChildren();
      if (policy !== 'never' && (snapshot.retentionPolicy === 'never' || policy < snapshot.retentionPolicy)) {
        const box = document.createElement('div');
        box.className = 'cc-inline-confirm';
        box.setAttribute('role', 'group');
        box.setAttribute('aria-label', 'Confirm shorter retention');
        const msg = document.createElement('p');
        msg.textContent = `Keep observations for ${policy} days? Older items may be permanently deleted.`;
        const btnRow = document.createElement('div');
        btnRow.className = 'cc-btn-row';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.dataset.action = 'retention-cancel';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', () => { retentionConfirmation.replaceChildren(); retention.focus(); });
        const apply = document.createElement('button');
        apply.type = 'button';
        apply.dataset.action = 'retention-apply';
        apply.textContent = 'Apply shorter retention';
        apply.addEventListener('click', (event) => {
          if (mutating || !snapshot || !retentionConfirmation.contains(event.currentTarget as Node)) return;
          retention.focus();
          retentionConfirmation.replaceChildren();
          void mutate({ type: CLEARCHOICE_REVIEW_RETENTION, version: 1, policy });
        });
        btnRow.append(cancel, apply);
        box.append(msg, btnRow);
        retentionConfirmation.append(box);
        cancel.focus();
      } else {
        void mutate({ type: CLEARCHOICE_REVIEW_RETENTION, version: 1, policy });
      }
    }
  });

  refreshButton.addEventListener('click', () => { void refresh(); });
  previous.addEventListener('click', () => { if (snapshot) void load(Math.max(0, snapshot.offset - 100)); });
  next.addEventListener('click', () => { if (snapshot) void load(snapshot.offset + 100); });
  void refresh();
  return { refresh };
}
