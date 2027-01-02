import type { ReviewItem } from '../shared/messages';
import { CLEARCHOICE_SUBSCRIPTION_HELP, isSubscriptionHelpResponse, CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING, CLEARCHOICE_SUBSCRIPTION_LIST, CLEARCHOICE_SUBSCRIPTION_CREATE, CLEARCHOICE_SUBSCRIPTION_UPDATE, CLEARCHOICE_SUBSCRIPTION_DELETE, isSubscriptionListResponse, isSubscriptionMutationResponse } from '../shared/messages';
import { isSubscriptionFields, normalizeMerchant, normalizeCurrency } from '../shared/models';
import type { Subscription } from '../shared/models';
import { installPopupFocusReveal, revealPopupFocus } from './focus-reveal';

export function mountSubscriptions(
  root: HTMLElement,
  options?: { onRestoreControl?: (control: HTMLButtonElement) => void },
) {
  installPopupFocusReveal(root.ownerDocument);
  // Fixed extension-owned template. User values use value/textContent only.
  root.innerHTML = `<section aria-label="Subscriptions" class="cc-tabpanel">
    <div class="cc-section-head">
      <div>
        <h2>Subscriptions</h2>
        <p class="cc-muted">Saved by you on this device. Deleting a record does not cancel billing.</p>
      </div>
      <button type="button" data-subscription-action="refresh" class="cc-btn-ghost">Refresh</button>
    </div>
    <div class="cc-btn-row">
      <button type="button" data-subscription-action="add" class="cc-btn-primary">Add subscription</button>
    </div>
    <p role="status" aria-live="polite" class="cc-status-line">Loading subscriptions…</p>
    <div data-subscription-empty class="cc-empty" hidden>
      <strong>No saved subscriptions yet</strong>
      <span>Add one manually or confirm an observation from Saved history.</span>
    </div>
    <div data-subscription-editor></div>
    <div data-subscription-list class="cc-list-reset"></div>
    <details>
      <summary>About cancellation help</summary>
      <div class="cc-details-body">
        <p>Help uses retained observations only. It cannot access payment accounts or cancel billing for you.</p>
      </div>
    </details>
  </section>`;

  const status = root.querySelector<HTMLElement>('[role="status"]')!;
  const emptyState = root.querySelector<HTMLElement>('[data-subscription-empty]')!;
  const list = root.querySelector<HTMLElement>('[data-subscription-list]')!;
  const editor = root.querySelector<HTMLElement>('[data-subscription-editor]')!;
  const add = root.querySelector<HTMLButtonElement>('[data-subscription-action="add"]')!;

  let entries: Subscription[] = [];
  let revision = 0;
  let busy = false;
  const helpControls = new Set<HTMLButtonElement>();
  let initialDraft = '';
  const draft = () => JSON.stringify(
    Array.from(
      editor.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea'),
      (field) => [field.name, field.value],
    ),
  );

  let suggestionOpen = false;
  let suggestionInvalidationPending = false;
  const invalidationMessage = 'Observation changed or refreshed. Review it again before saving a subscription.';

  function requestDiscard(proceed: () => void): void {
    const existingForm = editor.querySelector('form');
    if (!existingForm || draft() === initialDraft) {
      proceed();
      return;
    }
    const prior = editor.querySelector('[data-discard-confirm]');
    if (prior) {
      prior.querySelector<HTMLButtonElement>('[data-discard-keep]')?.focus();
      return;
    }
    const box = document.createElement('div');
    box.className = 'cc-inline-confirm';
    box.dataset.discardConfirm = '';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Discard unsaved changes');
    const msg = document.createElement('p');
    msg.textContent = 'Discard unsaved subscription changes?';
    const btnRow = document.createElement('div');
    btnRow.className = 'cc-btn-row';
    const keep = document.createElement('button');
    keep.type = 'button';
    keep.dataset.discardKeep = '';
    keep.textContent = 'Keep editing';
    keep.addEventListener('click', () => {
      box.remove();
      existingForm.querySelector<HTMLInputElement>('[name="merchant"]')?.focus();
    });
    const discard = document.createElement('button');
    discard.type = 'button';
    discard.className = 'cc-btn-danger';
    discard.textContent = 'Discard changes';
    discard.addEventListener('click', () => {
      box.remove();
      proceed();
    });
    btnRow.append(keep, discard);
    box.append(msg, btnRow);
    existingForm.prepend(box);
    keep.focus();
  }

  function invalidateSuggestion() {
    if (!suggestionOpen) return;
    if (busy) { suggestionInvalidationPending = true; return; }
    suggestionOpen = false;
    editor.replaceChildren();
    status.textContent = invalidationMessage;
  }

  function controls() {
    editor.setAttribute('aria-busy', String(busy));
    for (const control of root.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement>('button, input, select, textarea')) {
      control.disabled = busy || helpControls.has(control as HTMLButtonElement);
    }
  }

  async function refresh() {
    const current = ++revision;
    list.setAttribute('aria-busy', 'true');
    status.textContent = 'Refreshing subscriptions…';
    try {
      const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_SUBSCRIPTION_LIST, version: 1 });
      if (current !== revision) return false;
      if (!isSubscriptionListResponse(response)) throw new Error('Invalid list');
      entries = response.subscriptions;
      list.replaceChildren();
      emptyState.hidden = entries.length > 0;
      for (const entry of entries) {
        const row = document.createElement('article');
        row.className = 'cc-item-card';

        const head = document.createElement('div');
        head.className = 'cc-card-head';
        const text = document.createElement('h3');
        text.textContent = entry.merchant;
        const amount = document.createElement('span');
        amount.className = 'cc-tag cc-tag-accent subscription-amount';
        amount.textContent = `${entry.amount} ${entry.currency} · ${entry.cadence}${entry.customDescription ? `: ${entry.customDescription}` : ''}`;
        head.append(text, amount);
        row.append(head);

        if (entry.nextBillingDate) {
          const billing = document.createElement('p');
          billing.className = 'cc-muted';
          billing.append('Next billing: ');
          const time = document.createElement('time');
          time.dateTime = entry.nextBillingDate;
          time.textContent = entry.nextBillingDate;
          billing.append(time);
          row.append(billing);
        }

        if (entry.notes) {
          const notes = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = 'Notes';
          const content = document.createElement('div');
          content.className = 'cc-details-body';
          const p = document.createElement('p');
          p.textContent = entry.notes;
          content.append(p);
          notes.append(summary, content);
          row.append(notes);
        }

        const btnRow = document.createElement('div');
        btnRow.className = 'cc-btn-row';

        const edit = document.createElement('button');
        edit.type = 'button';
        edit.dataset.subscriptionAction = 'edit';
        edit.textContent = 'Edit';
        edit.setAttribute('aria-label', `Edit subscription ${entry.merchant}`);
        edit.addEventListener('click', () => { if (!busy) requestDiscard(() => form(entry)); });

        const helpButton = document.createElement('button');
        helpButton.type = 'button';
        helpButton.dataset.subscriptionAction = 'help';
        helpButton.textContent = 'Cancellation help';
        helpButton.setAttribute('aria-label', `Cancellation help for ${entry.merchant}`);

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.dataset.subscriptionAction = 'delete';
        remove.textContent = 'Delete';
        remove.setAttribute('aria-label', `Delete subscription ${entry.merchant}`);
        remove.addEventListener('click', () => {
          if (busy) return;
          requestDiscard(() => {
            suggestionOpen = false;
            suggestionInvalidationPending = false;
            editor.innerHTML = `<div role="group" aria-label="Delete confirmation" class="cc-inline-confirm">
              <h3>Delete subscription?</h3>
              <p data-delete-merchant></p>
              <p>Deletes this local record only. This does not cancel billing.</p>
              <div class="cc-btn-row">
                <button type="button" data-subscription-action="cancel">Cancel</button>
                <button type="button" data-subscription-action="confirm-delete">Delete subscription</button>
              </div>
            </div>`;
            editor.querySelector('[data-delete-merchant]')!.textContent = entry.merchant;
            const cancel = editor.querySelector<HTMLButtonElement>('[data-subscription-action="cancel"]')!;
            cancel.focus();
            cancel.addEventListener('click', () => { editor.replaceChildren(); remove.focus(); });
            const confirm = editor.querySelector<HTMLButtonElement>('[data-subscription-action="confirm-delete"]')!;
            confirm.addEventListener('click', () => {
              if (busy) return;
              busy = true;
              revision++;
              controls();
              status.textContent = 'Deleting subscription…';
              void (async () => {
                try {
                  const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_SUBSCRIPTION_DELETE, version: 1, id: entry.id });
                  if (!isSubscriptionMutationResponse(response) || response.type !== CLEARCHOICE_SUBSCRIPTION_DELETE || response.id !== entry.id) throw new Error('Invalid delete');
                  if (!await refresh() || entries.some((saved) => saved.id === entry.id)) throw new Error('Delete readback mismatch');
                  editor.replaceChildren();
                  status.textContent = 'Subscription deleted locally.';
                  add.focus();
                } catch {
                  status.textContent = 'Could not delete local subscription. Check the list before retrying.';
                } finally {
                  busy = false;
                  controls();
                  if (!editor.childElementCount) add.focus();
                }
              })();
            });
          });
        });

        const helpRegion = document.createElement('div');
        helpRegion.setAttribute('role', 'status');
        helpRegion.setAttribute('aria-live', 'polite');
        helpRegion.className = 'cc-muted';
        let helpPending = false;
        helpButton.addEventListener('click', () => {
          if (busy || helpPending || !row.isConnected) return;
          const helpRevision = revision;
          helpPending = true;
          helpControls.add(helpButton);
          helpButton.disabled = true;
          helpRegion.setAttribute('aria-busy', 'true');
          helpRegion.textContent = 'Loading cancellation help…';
          const live = () => helpRevision === revision && row.isConnected && root.contains(row);
          void (async () => {
            try {
              const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_SUBSCRIPTION_HELP, version: 1, id: entry.id });
              if (!live()) return;
              if (!isSubscriptionHelpResponse(response) || response.id !== entry.id) throw new Error('Invalid help');
              helpRegion.replaceChildren();
              const help = response.help;
              if (help.kind === 'none') {
                helpRegion.textContent = 'No known provider site; check your billing provider';
                return;
              }
              const link = document.createElement('a');
              link.href = help.kind === 'guide' ? help.destination : help.originURL;
              link.target = '_blank';
              link.rel = 'noopener noreferrer';
              link.textContent = help.kind === 'guide' ? `Official guide (reviewed ${help.lastReviewed})` : 'Visit site — not a cancellation guide';
              helpRegion.append(link);
              if (help.kind === 'guide') {
                const detail = document.createElement('p');
                detail.textContent = `${help.title}. ${help.caveat}`;
                helpRegion.append(detail);
              }
            } catch {
              if (live()) helpRegion.textContent = 'Could not load cancellation help. Try again; check your billing provider.';
            } finally {
              helpPending = false;
              helpControls.delete(helpButton);
              helpButton.disabled = busy;
              helpRegion.setAttribute('aria-busy', 'false');
            }
          })();
        });

        btnRow.append(edit, helpButton, remove);
        row.append(btnRow, helpRegion);
        list.append(row);
      }
      status.textContent = entries.length ? `${entries.length} subscription${entries.length === 1 ? '' : 's'} saved locally.` : 'No subscriptions saved.';
      return true;
    } catch {
      if (current === revision) status.textContent = 'Could not load local subscriptions. Try again.';
      return false;
    } finally {
      if (current === revision) list.setAttribute('aria-busy', 'false');
    }
  }

  function form(entry?: Subscription, source?: ReviewItem, returnControl?: HTMLButtonElement) {
    suggestionOpen = !!source;
    suggestionInvalidationPending = false;
    status.textContent = 'Save explicitly to confirm changes.';
    editor.innerHTML = `<form class="cc-editor" novalidate autocomplete="off">
      <h3>Add subscription</h3>
      <p class="cc-muted">Do not enter payment or account details.</p>
      <label for="sub-merchant">Merchant
        <input id="sub-merchant" name="merchant" maxlength="120" placeholder="e.g. Northwind Goods" required>
      </label>
      <div class="cc-form-grid">
        <label for="sub-amount">Amount
          <input id="sub-amount" name="amount" placeholder="12.99" inputmode="decimal" required>
        </label>
        <label for="sub-currency">Currency
          <select id="sub-currency" name="currency" required>
            <option value="USD" selected>USD</option>
            <option value="EUR">EUR</option>
            <option value="GBP">GBP</option>
            <option value="CAD">CAD</option>
            <option value="AUD">AUD</option>
            <option value="JPY">JPY</option>
            <option value="CHF">CHF</option>
            <option value="INR">INR</option>
            <option value="MXN">MXN</option>
            <option value="BRL">BRL</option>
          </select>
        </label>
      </div>
      <div class="cc-form-grid-even">
        <label for="sub-cadence">Billing cycle
          <select id="sub-cadence" name="cadence">
            <option value="weekly">Weekly</option>
            <option value="monthly" selected>Monthly</option>
            <option value="quarterly">Quarterly</option>
            <option value="yearly">Yearly</option>
            <option value="custom">Custom</option>
          </select>
        </label>
        <label for="sub-next">Next bill date (optional)
          <input id="sub-next" name="nextBillingDate" placeholder="YYYY-MM-DD">
        </label>
      </div>
      <label for="sub-custom">Custom schedule
        <input id="sub-custom" name="customDescription" maxlength="120" placeholder="e.g. Every 6 weeks">
      </label>
      <label for="sub-notes">Notes (optional)
        <textarea id="sub-notes" name="notes" maxlength="500" placeholder="Reminder or cancellation details"></textarea>
      </label>
      <div class="cc-btn-row">
        <button type="submit" class="cc-btn-primary">Save subscription</button>
        <button type="button" data-subscription-action="cancel">Cancel</button>
      </div>
    </form>`;
    const element = editor.querySelector('form')!;
    element.addEventListener('focusin', (event) => {
      if (event.target instanceof HTMLElement && event.target.matches('input, select, textarea, button')) revealPopupFocus(event.target);
    });
    element.querySelector('[data-subscription-action="cancel"]')!.addEventListener('click', () => {
      if (busy) return;
      suggestionOpen = false;
      editor.replaceChildren();
      status.textContent = 'Editor closed; no changes saved.';
      if (returnControl?.isConnected) {
        options?.onRestoreControl?.(returnControl);
        returnControl.focus();
      } else {
        add.focus();
      }
    });
    if (source) {
      element.querySelector('h3')!.textContent = 'Confirm observation as subscription';
      const provenance = document.createElement('p');
      provenance.className = 'cc-quote';
      provenance.textContent = `Observation only — ${source.origin} · ${source.kind} · ${source.screenedExcerpt}. Complete the fields yourself; only Save subscription confirms.`;
      element.querySelector('h3')!.after(provenance);
      const currencySelect = element.elements.namedItem('currency') as HTMLSelectElement;
      const blankCurrency = document.createElement('option');
      blankCurrency.value = '';
      blankCurrency.textContent = 'Choose';
      currencySelect.prepend(blankCurrency);
      currencySelect.value = '';
      const cadence = element.elements.namedItem('cadence') as HTMLSelectElement;
      const blank = document.createElement('option');
      blank.value = '';
      blank.textContent = 'Choose cycle';
      cadence.prepend(blank);
      cadence.value = '';
    }
    if (entry) {
      element.querySelector('h3')!.textContent = 'Edit subscription';
      const currencySelect = element.elements.namedItem('currency') as HTMLSelectElement;
      if (entry.currency && !Array.from(currencySelect.options).some((opt) => opt.value === entry.currency)) {
        const extra = document.createElement('option');
        extra.value = entry.currency;
        extra.textContent = entry.currency;
        currencySelect.append(extra);
      }
      for (const name of ['merchant', 'amount', 'currency', 'cadence', 'customDescription', 'nextBillingDate', 'notes'] as const) {
        (element.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement).value = entry[name] ?? '';
      }
    }
    const custom = element.querySelector<HTMLInputElement>('[name="customDescription"]')!.closest('label')!;
    const cadenceControl = element.elements.namedItem('cadence') as HTMLSelectElement;
    const showCustom = () => { custom.hidden = cadenceControl.value !== 'custom'; };
    cadenceControl.addEventListener('change', showCustom);
    showCustom();
    initialDraft = draft();
    const read = (name: string) => (element.elements.namedItem(name) as HTMLInputElement).value;
    element.querySelector<HTMLInputElement>('[name="merchant"]')!.focus();

    element.addEventListener('submit', (event) => {
      event.preventDefault();
      if (busy || !element.isConnected) return;
      const fields = {
        merchant: normalizeMerchant(read('merchant')),
        amount: read('amount'),
        currency: normalizeCurrency(read('currency')),
        cadence: read('cadence'),
        ...(read('cadence') === 'custom' ? { customDescription: read('customDescription') } : {}),
        ...(read('nextBillingDate') ? { nextBillingDate: read('nextBillingDate') } : {}),
        ...(read('notes') ? { notes: read('notes') } : {}),
      };
      for (const field of element.querySelectorAll('[aria-invalid]')) {
        field.removeAttribute('aria-invalid');
        const desc = field.getAttribute('aria-describedby');
        if (desc?.startsWith('subscription-error-')) field.removeAttribute('aria-describedby');
      }
      for (const error of element.querySelectorAll('[data-field-error]')) error.remove();
      if (!isSubscriptionFields(fields)) {
        const baseline = { merchant: 'Merchant', amount: '1.00', currency: 'USD', cadence: 'monthly' };
        const messages: Record<string, string> = {
          merchant: 'Enter a merchant name without payment, account, or URL details.',
          amount: 'Enter an amount like 12.99.',
          currency: 'Choose a currency.',
          cadence: 'Choose a billing cycle.',
          customDescription: 'Describe the schedule without payment, account, or URL details.',
          nextBillingDate: 'Use the format YYYY-MM-DD.',
          notes: 'Use plain notes without payment, account, or URL details.',
        };
        let first: HTMLElement | undefined;
        for (const name of Object.keys(messages)) {
          if (name === 'customDescription' && fields.cadence !== 'custom') continue;
          const candidate = name === 'customDescription'
            ? { ...baseline, cadence: 'custom', customDescription: read(name) }
            : name === 'cadence'
              ? { ...baseline, cadence: fields.cadence, ...(fields.cadence === 'custom' ? { customDescription: 'Custom schedule' } : {}) }
              : { ...baseline, ...(Object.hasOwn(fields, name) ? { [name]: fields[name as keyof typeof fields] } : {}) };
          if (isSubscriptionFields(candidate)) continue;
          const field = element.elements.namedItem(name) as HTMLElement;
          const error = document.createElement('span');
          error.id = `subscription-error-${name}`;
          error.dataset.fieldError = '';
          error.textContent = messages[name];
          field.setAttribute('aria-invalid', 'true');
          field.setAttribute('aria-describedby', error.id);
          field.after(error);
          first ??= field;
        }
        status.textContent = 'Invalid subscription. Check the highlighted fields.';
        first?.focus();
        return;
      }
      const save = element.querySelector<HTMLButtonElement>('[type="submit"]')!;
      if (save.disabled) return;
      busy = true;
      revision++;
      controls();
      status.textContent = 'Saving subscription…';
      void (async () => {
        try {
          const type = source ? CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING : entry ? CLEARCHOICE_SUBSCRIPTION_UPDATE : CLEARCHOICE_SUBSCRIPTION_CREATE;
          const response: unknown = await chrome.runtime.sendMessage({ type, version: 1, fields, ...(source ? { id: source.id } : entry ? { id: entry.id } : {}) });
          if (!isSubscriptionMutationResponse(response) || response.type !== type || !('subscription' in response)
            || (entry && response.subscription.id !== entry.id)
            || (source && response.subscription.sourceFindingId !== source.id)
            || Object.entries(fields).some(([key, value]) => response.subscription[key as keyof Subscription] !== value)
            || ['customDescription', 'nextBillingDate', 'notes'].some((key) => !Object.hasOwn(fields, key) && Object.hasOwn(response.subscription, key))) {
            throw new Error('Invalid save');
          }
          if (!await refresh()) throw new Error('Save readback failed');
          if (!entries.some((saved) => Object.keys(saved).length === Object.keys(response.subscription).length
            && Object.entries(response.subscription).every(([key, value]) => saved[key as keyof Subscription] === value))) {
            throw new Error('Save readback mismatch');
          }
          suggestionOpen = false;
          editor.replaceChildren();
          status.textContent = 'Subscription saved locally.';
        } catch {
          status.textContent = 'Could not save local subscription. Check the list before retrying.';
          if (source && suggestionInvalidationPending) status.textContent += ` ${invalidationMessage}`;
        } finally {
          if (source && suggestionInvalidationPending) {
            suggestionInvalidationPending = false;
            suggestionOpen = false;
            editor.replaceChildren();
          }
          busy = false;
          controls();
          if (!editor.childElementCount) add.focus();
        }
      })();
    });
  }

  root.querySelector('[data-subscription-action="refresh"]')!.addEventListener('click', () => {
    if (!busy) { invalidateSuggestion(); void refresh(); }
  });
  add.addEventListener('click', () => { if (!busy) requestDiscard(() => form()); });
  void refresh();
  return {
    refresh,
    invalidateSuggestion,
    reviewAsSubscription: (item: ReviewItem, control: HTMLButtonElement) => {
      if (!busy) requestDiscard(() => form(undefined, { ...item }, control));
    },
  };
}
