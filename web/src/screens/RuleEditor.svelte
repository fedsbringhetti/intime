<script lang="ts">
  import { onMount } from 'svelte'
  import {
    ApiError,
    createRule,
    deleteRule,
    errorText,
    getRule,
    getStop,
    searchStops,
    testRule,
    updateRule,
    type Rule,
    type RuleTestResult,
    type StopInfo,
  } from '../lib/api'
  import ErrorCard from '../lib/components/ErrorCard.svelte'
  import Icon from '../lib/components/Icon.svelte'
  import Notice from '../lib/components/Notice.svelte'
  import SkeletonRows from '../lib/components/SkeletonRows.svelte'
  import { displayName } from '../lib/format'
  import { goBack, navigate } from '../lib/navigation.svelte'
  import {
    ALL_DAYS,
    MAX_DEPARTURES_MAX,
    MAX_DEPARTURES_MIN,
    WEEKDAYS,
    WINDOW_MAX,
    WINDOW_MIN,
    WINDOW_STEP,
    WORKING_DAYS,
    applyPrefill,
    buildRuleInput,
    canSave,
    RULE_DELAY_MAX,
    clampMaxDepartures,
    clampRuleDelay,
    ruleErrorText,
    clampWindow,
    emptyForm,
    formFromRule,
    toggleDay,
    toggleLineChoice,
    type RuleForm,
    type RulePrefill,
  } from '../lib/rules'
  import { DELAY_MIN, REMINDER_CHOICES, toggleReminder } from '../lib/tracking'

  interface Props {
    /** The saved rule to edit; `null` for a new one. */
    id: string | null
    prefill?: RulePrefill
  }

  let { id, prefill = {} }: Props = $props()

  /** Pause after the last key before searching for a stop. */
  const PAUSE_MS = 250

  let form = $state<RuleForm>(emptyForm())
  let original = $state<Rule | null>(null)
  let loading = $state(true)
  let loadFailure = $state<string | null>(null)
  let gone = $state(false)
  let stopGone = $state(false)

  async function load() {
    loading = true
    loadFailure = null
    try {
      if (id !== null) {
        const rule = await getRule(id)
        original = rule
        form = formFromRule(rule)
        stopGone = rule.stop === null
      } else {
        form = applyPrefill(emptyForm(), prefill)
        if (prefill.stop) {
          try {
            form.stop = await getStop(prefill.stop)
          } catch (error) {
            // A stop that cannot be found only leaves the field empty.
            if (!(error instanceof ApiError && error.status === 404)) throw error
          }
        }
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && id !== null) gone = true
      else loadFailure = errorText(error)
    } finally {
      loading = false
    }
  }
  onMount(load)

  // ---- Stop search ----

  let query = $state('')
  let results = $state<StopInfo[] | null>(null)
  let searching = $state(false)
  let searchFailure = $state<string | null>(null)

  $effect(() => {
    const text = query.trim()
    if (text === '') {
      results = null
      searching = false
      searchFailure = null
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      searching = true
      searchFailure = null
      searchStops(text, controller.signal)
        .then((stops) => {
          results = stops
          searching = false
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return
          searchFailure = errorText(error)
          searching = false
        })
    }, PAUSE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  })

  function pickStop(stop: StopInfo) {
    const names = stop.lines.map((line) => line.name)
    form.stop = stop
    // Lines of another stop do not carry over.
    form.lines = form.lines.filter((line) => names.includes(line))
    if (!names.includes(form.line)) form.line = ''
    stopGone = false
    query = ''
    results = null
  }

  function changeStop() {
    form.stop = null
  }

  // ---- Lines ----

  /** The lines of the stop, plus the one chosen when the stop does not list it. */
  let lineNames = $derived.by(() => {
    const names = form.stop?.lines.map((line) => line.name) ?? []
    const chosen = form.kind === 'summary' ? form.lines : form.line ? [form.line] : []
    return [...names, ...chosen.filter((line) => !names.includes(line))]
  })

  // ---- Save, test, delete ----

  let saving = $state(false)
  let failure = $state<string | null>(null)

  async function save() {
    if (saving || !canSave(form)) return
    saving = true
    failure = null
    try {
      const body = buildRuleInput(form, original)
      if (id === null) {
        await createRule(body)
        navigate('/notifiche', { replace: true })
      } else {
        await updateRule(id, body)
        goBack('/notifiche')
      }
    } catch (error) {
      failure = ruleErrorText(error)
      saving = false
    }
  }

  let testing = $state(false)
  let testResult = $state<RuleTestResult | null>(null)
  let testFailure = $state<string | null>(null)

  async function test() {
    if (id === null || testing) return
    testing = true
    testResult = null
    testFailure = null
    try {
      testResult = await testRule(id)
    } catch (error) {
      testFailure = ruleErrorText(error)
    } finally {
      testing = false
    }
  }

  let confirmDelete = $state(false)
  let deleting = $state(false)
  let deleteFailure = $state<string | null>(null)

  async function remove() {
    if (id === null || deleting) return
    deleting = true
    deleteFailure = null
    try {
      await deleteRule(id)
      goBack('/notifiche')
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        goBack('/notifiche')
        return
      }
      deleteFailure = ruleErrorText(error)
      deleting = false
    }
  }

  function back(event: MouseEvent) {
    event.preventDefault()
    goBack('/notifiche')
  }

  let title = $derived(id === null ? 'Nuova regola' : 'Modifica regola')
</script>

<header>
  <div class="bar">
    <a class="back" href="/notifiche" onclick={back}>
      <Icon name="back" size={22} stroke={2.4} />Notifiche
    </a>
  </div>
  <h1>{title}</h1>
</header>

{#if gone}
  <p class="card message">Questa regola non esiste più.</p>
{:else if loadFailure}
  <ErrorCard message={loadFailure} retry={load} />
{:else if loading}
  <div class="card"><SkeletonRows count={4} /></div>
{:else}
  <form
    onsubmit={(event) => {
      event.preventDefault()
      save()
    }}
  >
    {#if id === null}
      <div class="segmented" role="radiogroup" aria-label="Tipo di regola">
        <button
          type="button"
          role="radio"
          aria-checked={form.kind === 'summary'}
          class:on={form.kind === 'summary'}
          onclick={() => (form.kind = 'summary')}>Riepilogo</button
        >
        <button
          type="button"
          role="radio"
          aria-checked={form.kind === 'track'}
          class:on={form.kind === 'track'}
          onclick={() => (form.kind = 'track')}>Segui una corsa</button
        >
      </div>
    {/if}
    <p class="explain">
      {#if form.kind === 'summary'}
        All'orario scelto ricevi le prossime partenze dalla fermata.
      {:else}
        Ogni giorno seguo la corsa di questa linea e ti avviso prima che passi, se ritarda o se
        viene soppressa.
      {/if}
    </p>

    <section class="card block">
      <div class="field">
        <label class="label" for="rule-name">Nome</label>
        <input
          id="rule-name"
          type="text"
          bind:value={form.name}
          maxlength="100"
          placeholder={form.kind === 'summary' ? 'Casa → lavoro' : 'Il bus delle 8:05'}
          autocomplete="off"
        />
      </div>
    </section>

    <section class="card block" aria-labelledby="stop-h">
      <h2 id="stop-h">Fermata</h2>
      {#if stopGone}
        <Notice message="La fermata di questa regola non esiste più: scegline un'altra." />
      {/if}
      {#if form.stop}
        <div class="chosen">
          <span class="chosen-text">
            <span class="name">{displayName(form.stop.name)}</span>
            <span class="sub">{form.stop.code}</span>
          </span>
          <button type="button" class="text" onclick={changeStop}>Cambia</button>
        </div>
      {:else}
        <label class="search">
          <Icon name="search" size={20} />
          <span class="visually-hidden">Cerca la fermata</span>
          <input
            type="search"
            bind:value={query}
            placeholder="Fermata, via o codice"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
          />
        </label>
        {#if searchFailure}
          <p class="problem" role="alert">{searchFailure}</p>
        {:else if results !== null && results.length === 0}
          <p class="sub">Nessuna fermata trovata.</p>
        {:else if results !== null}
          <ul class="results" class:loading={searching} aria-busy={searching}>
            {#each results as stop (stop.id)}
              <li>
                <button type="button" onclick={() => pickStop(stop)}>
                  <span class="name">{displayName(stop.name)}</span>
                  <span class="sub">{stop.code}</span>
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    </section>

    <section class="card block">
      <fieldset>
        <legend>Giorni</legend>
        <div class="chips days">
          {#each WEEKDAYS as day (day.id)}
            <button
              type="button"
              class="chip"
              class:on={form.days.includes(day.id)}
              aria-pressed={form.days.includes(day.id)}
              aria-label={day.long}
              onclick={() => (form.days = toggleDay(form.days, day.id))}>{day.short}</button
            >
          {/each}
        </div>
        <div class="presets">
          <button type="button" class="text" onclick={() => (form.days = [...WORKING_DAYS])}>
            Feriali
          </button>
          <button type="button" class="text" onclick={() => (form.days = [...ALL_DAYS])}>
            Tutti
          </button>
        </div>
      </fieldset>
      <div class="field">
        <label class="label" for="rule-time">
          {form.kind === 'summary' ? 'Orario' : 'Partenza programmata'}
        </label>
        <input id="rule-time" type="time" bind:value={form.time} required />
      </div>
      <div class="row">
        <span id="holidays-l">Salta i festivi</span>
        <button
          type="button"
          class="switch"
          role="switch"
          aria-checked={form.skipHolidays}
          aria-label="Salta i festivi"
          onclick={() => (form.skipHolidays = !form.skipHolidays)}
        >
          <span class="knob"></span>
        </button>
      </div>
    </section>

    {#if form.kind === 'summary'}
      <section class="card block">
        <fieldset>
          <legend>Linee</legend>
          {#if lineNames.length > 0}
            <div class="chips wrap">
              {#each lineNames as line (line)}
                <button
                  type="button"
                  class="chip"
                  class:on={form.lines.includes(line)}
                  aria-pressed={form.lines.includes(line)}
                  onclick={() => (form.lines = toggleLineChoice(form.lines, line))}>{line}</button
                >
              {/each}
            </div>
          {/if}
          <p class="sub">
            {form.lines.length === 0 ? 'Tutte le linee della fermata.' : 'Solo le linee scelte.'}
          </p>
        </fieldset>
        <div class="row">
          <span id="window-l">Partenze nei prossimi</span>
          <div class="stepper">
            <button
              type="button"
              aria-label="Meno minuti"
              disabled={form.windowMinutes <= WINDOW_MIN}
              onclick={() => (form.windowMinutes = clampWindow(form.windowMinutes - WINDOW_STEP))}
              >−</button
            >
            <span class="value" aria-live="polite"
              >{form.windowMinutes} min</span
            >
            <button
              type="button"
              aria-label="Più minuti"
              disabled={form.windowMinutes >= WINDOW_MAX}
              onclick={() => (form.windowMinutes = clampWindow(form.windowMinutes + WINDOW_STEP))}
              >+</button
            >
          </div>
        </div>
        <div class="row">
          <span id="max-l">Al massimo</span>
          <div class="stepper">
            <button
              type="button"
              aria-label="Meno partenze"
              disabled={form.maxDepartures <= MAX_DEPARTURES_MIN}
              onclick={() => (form.maxDepartures = clampMaxDepartures(form.maxDepartures - 1))}
              >−</button
            >
            <span class="value" aria-live="polite"
              >{form.maxDepartures} partenze</span
            >
            <button
              type="button"
              aria-label="Più partenze"
              disabled={form.maxDepartures >= MAX_DEPARTURES_MAX}
              onclick={() => (form.maxDepartures = clampMaxDepartures(form.maxDepartures + 1))}
              >+</button
            >
          </div>
        </div>
      </section>
    {:else}
      <section class="card block">
        <fieldset>
          <legend>Linea</legend>
          {#if lineNames.length > 0}
            <div class="chips wrap" role="radiogroup" aria-label="Linea">
              {#each lineNames as line (line)}
                <button
                  type="button"
                  role="radio"
                  class="chip"
                  class:on={form.line === line}
                  aria-checked={form.line === line}
                  onclick={() => (form.line = line)}>{line}</button
                >
              {/each}
            </div>
          {:else}
            <p class="sub">Scegli prima la fermata.</p>
          {/if}
        </fieldset>
        <fieldset>
          <legend>Ricordamelo prima della partenza</legend>
          <div class="chips">
            {#each REMINDER_CHOICES as minutes (minutes)}
              <button
                type="button"
                class="chip"
                class:on={form.reminders.includes(minutes)}
                aria-pressed={form.reminders.includes(minutes)}
                onclick={() => (form.reminders = toggleReminder(form.reminders, minutes))}
                >{minutes} min</button
              >
            {/each}
          </div>
        </fieldset>
        <div class="row">
          <span id="delay-l">Avvisami se ritarda di almeno</span>
          <div class="stepper">
            <button
              type="button"
              aria-label="Meno"
              disabled={form.delay <= DELAY_MIN}
              onclick={() => (form.delay = clampRuleDelay(form.delay - 1))}>−</button
            >
            <span class="value" aria-live="polite">{form.delay} min</span>
            <button
              type="button"
              aria-label="Più"
              disabled={form.delay >= RULE_DELAY_MAX}
              onclick={() => (form.delay = clampRuleDelay(form.delay + 1))}>+</button
            >
          </div>
        </div>
      </section>
    {/if}

    {#if failure}<p class="problem" role="alert">{failure}</p>{/if}
    <button type="submit" class="primary" disabled={saving || !canSave(form)}>Salva</button>
  </form>

  {#if id !== null}
    <section class="card block" aria-label="Prova ed eliminazione">
      <button type="button" class="secondary" onclick={test} disabled={testing}>
        Prova adesso
      </button>
      {#if testResult}
        <div class="sent" role="status">
          <strong>{testResult.title}</strong>
          <span>{testResult.body}</span>
          <span class="sub">
            {#if testResult.sent > 0}
              Inviata a {testResult.sent} {testResult.sent === 1 ? 'dispositivo' : 'dispositivi'}.
            {:else}
              Non è arrivata a nessun dispositivo.
            {/if}
          </span>
        </div>
      {/if}
      {#if testFailure}<p class="problem" role="alert">{testFailure}</p>{/if}

      {#if confirmDelete}
        <p class="confirm">Eliminare questa regola? Non si può annullare.</p>
        <div class="actions">
          <button type="button" class="danger" onclick={remove} disabled={deleting}>Elimina</button>
          <button type="button" class="secondary" onclick={() => (confirmDelete = false)}>
            Annulla
          </button>
        </div>
      {:else}
        <button type="button" class="danger" onclick={() => (confirmDelete = true)}>Elimina</button>
      {/if}
      {#if deleteFailure}<p class="problem" role="alert">{deleteFailure}</p>{/if}
    </section>
  {/if}
{/if}

<style>
  header {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .bar {
    display: flex;
    align-items: center;
    min-height: var(--touch);
    margin: 0 -8px;
  }

  .back {
    display: flex;
    align-items: center;
    gap: 2px;
    height: var(--touch);
    padding: 0 8px;
    color: var(--accent);
  }

  h1 {
    margin: 0;
    font-size: 30px;
    font-weight: 700;
    letter-spacing: -0.4px;
  }

  h2,
  legend {
    margin: 0;
    padding: 0;
    font-size: var(--size-secondary);
    font-weight: 600;
  }

  p {
    margin: 0;
  }

  form {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .message {
    padding: 20px var(--gutter);
    text-align: center;
    color: var(--text-2);
  }

  .explain,
  .sub {
    font-size: var(--size-secondary);
    color: var(--text-2);
  }

  .block {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px var(--gutter);
  }

  fieldset {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .label {
    font-size: var(--size-secondary);
    font-weight: 600;
  }

  input[type='text'],
  input[type='time'],
  .search {
    box-sizing: border-box;
    width: 100%;
    height: var(--touch);
    padding: 0 12px;
    border: 0;
    border-radius: var(--radius-field);
    background: var(--fill);
    color: var(--text);
  }

  input[type='time'] {
    font-variant-numeric: tabular-nums;
  }

  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text-2);
  }

  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--text);
    outline: none;
  }

  .search input::-webkit-search-cancel-button {
    display: none;
  }

  .results {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .results.loading {
    opacity: 0.6;
  }

  .results li + li {
    border-top: 1px solid var(--separator);
  }

  .results button,
  .chosen {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    min-height: var(--touch);
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text);
    text-align: left;
    font-size: var(--size-body);
  }

  .chosen {
    align-items: center;
  }

  .chosen-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .text {
    height: var(--touch);
    padding: 0 4px;
    border: 0;
    background: transparent;
    color: var(--accent);
    font-size: var(--size-secondary);
    font-weight: 600;
  }

  .segmented {
    display: flex;
    gap: 4px;
    padding: 3px;
    border-radius: var(--radius-field);
    background: var(--fill);
  }

  .segmented button {
    flex: 1;
    height: 38px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--text);
    font-size: var(--size-secondary);
    font-weight: 600;
  }

  .segmented button.on {
    background: var(--surface);
  }

  .chips {
    display: flex;
    gap: 6px;
  }

  .chips.wrap {
    flex-wrap: wrap;
  }

  .chip {
    flex: 1;
    min-width: 44px;
    height: var(--touch);
    padding: 0 8px;
    border: 0;
    border-radius: 22px;
    background: var(--fill);
    color: var(--text);
    font-size: var(--size-secondary);
    font-weight: 600;
  }

  .chips.wrap .chip {
    flex: 0 0 auto;
  }

  .chip.on {
    background: var(--accent);
    color: var(--bg);
  }

  .days .chip {
    min-width: 0;
    padding: 0;
    font-size: var(--size-caption);
  }

  .presets {
    display: flex;
    gap: 8px;
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: var(--touch);
  }

  .switch {
    position: relative;
    flex-shrink: 0;
    width: 51px;
    height: 31px;
    padding: 0;
    border: 0;
    border-radius: 16px;
    background: var(--fill);
  }

  .switch[aria-checked='true'] {
    background: var(--on-time);
  }

  .knob {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 27px;
    height: 27px;
    border-radius: 50%;
    background: #ffffff;
    transition: transform 0.15s;
  }

  .switch[aria-checked='true'] .knob {
    transform: translateX(20px);
  }

  .stepper {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .stepper button {
    width: var(--touch);
    height: var(--touch);
    border: 0;
    border-radius: 50%;
    background: var(--fill);
    color: var(--accent);
    font-size: 22px;
    font-weight: 600;
  }

  .stepper button:disabled {
    opacity: 0.4;
  }

  .value {
    min-width: 76px;
    text-align: center;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .name {
    font-size: var(--size-body);
  }

  .problem {
    font-size: var(--size-caption);
    color: var(--danger);
  }

  .primary,
  .secondary,
  .danger {
    width: 100%;
    height: 50px;
    border: 0;
    border-radius: var(--radius-field);
    font-size: var(--size-body);
    font-weight: 600;
  }

  .primary {
    background: var(--accent);
    color: var(--bg);
  }

  .secondary {
    background: var(--fill);
    color: var(--accent);
  }

  .danger {
    background: var(--fill);
    color: var(--danger);
  }

  button:disabled {
    opacity: 0.6;
  }

  .sent {
    white-space: pre-line;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 12px;
    border-radius: var(--radius-field);
    background: var(--fill);
    font-size: var(--size-secondary);
  }

  .confirm {
    font-size: var(--size-secondary);
    font-weight: 600;
  }

  .actions {
    display: flex;
    gap: 10px;
  }
</style>
