/**
 * Diálogo «Claves de IA» para el modo local (sin editar archivos `.env` a mano).
 *
 * Las claves se guardan directamente en el servidor local y se aplican al instante sin reiniciar.
 * El servidor nunca devuelve los valores guardados: solo indica qué proveedor está configurado.
 */
import { button, h } from './dom';

interface KeysResponse {
  editable: boolean;
  keys: Record<string, boolean>;
}

const PROVIDERS = [
  {
    key: 'GEMINI_API_KEY',
    title: 'Google Gemini (recomendado)',
    desc: 'Generación de renders arquitectónicos y vídeos con Google Gemini Omni.',
    placeholder: 'AIza…',
  },
  {
    key: 'OPENAI_API_KEY',
    title: 'OpenAI',
    desc: 'Renders con GPT Image y edición del proyecto.',
    placeholder: 'sk-…',
  },
  {
    key: 'ANTHROPIC_API_KEY',
    title: 'Anthropic (Claude)',
    desc: '«Mejorar con Claude» y edición del proyecto con lenguaje natural.',
    placeholder: 'sk-ant-…',
  },
] as const;

export class KeysDialog {
  readonly element: HTMLElement;
  private readonly body = h('div', { class: 'generate-body' });
  private readonly footer = h('div', { class: 'generate-footer' });
  private state: KeysResponse | null = null;
  private error: string | null = null;
  private saving = false;

  constructor(
    private readonly server: string,
    private readonly notify: (
      text: string,
      kind?: 'info' | 'success' | 'warning' | 'error',
    ) => void,
  ) {
    this.element = h(
      'div',
      {
        class: 'library-overlay generate-overlay',
        hidden: true,
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Claves de IA' },
      },
      h(
        'div',
        { class: 'library-card generate-card' },
        h(
          'header',
          { class: 'library-header' },
          h(
            'div',
            { class: 'library-heading' },
            h('h2', { class: 'library-title', textContent: 'Claves de IA' }),
            h('span', {
              class: 'library-summary',
              textContent: 'Se guardan solo en tu ordenador y se activan al instante',
            }),
          ),
          button({
            label: 'Cerrar',
            icon: 'close',
            variant: 'ghost',
            size: 'sm',
            onClick: () => this.close(),
          }),
        ),
        this.body,
        this.footer,
      ),
    );
    this.element.addEventListener('click', (event) => {
      if (event.target === this.element) this.close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.visible) {
        event.stopImmediatePropagation();
        this.close();
      }
    });
    document.body.append(this.element);
  }

  get visible(): boolean {
    return !this.element.hidden;
  }

  open(): void {
    this.error = null;
    this.element.hidden = false;
    this.render();
    void this.load();
  }

  close(): void {
    this.element.hidden = true;
  }

  private url(path: string): string {
    return new URL(path, this.server).toString();
  }

  private async load(): Promise<void> {
    try {
      const res = await fetch(this.url('/api/settings/keys'));
      if (!res.ok) throw new Error(`Error ${res.status}`);
      this.state = (await res.json()) as KeysResponse;
      this.error = null;
    } catch {
      this.state = null;
      this.error = 'No se pudo consultar el estado de las claves en el servidor local.';
    }
    this.render();
  }

  private async save(updates: Record<string, string>): Promise<void> {
    if (this.saving || Object.keys(updates).length === 0) return;
    this.saving = true;
    this.error = null;
    this.render();
    try {
      const res = await fetch(this.url('/api/settings/keys'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      const payload = (await res.json().catch(() => ({}))) as Partial<KeysResponse> & {
        error?: string;
      };
      if (!res.ok) throw new Error(payload.error ?? `Error ${res.status}`);
      this.state = { editable: Boolean(payload.editable), keys: payload.keys ?? {} };
      this.notify('Claves de IA actualizadas y activas.', 'success');
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.saving = false;
      this.render();
    }
  }

  private render(): void {
    if (!this.state && !this.error) {
      this.body.replaceChildren(h('p', { class: 'library-note', textContent: 'Consultando…' }));
      this.footer.replaceChildren();
      return;
    }
    if (!this.state) {
      this.body.replaceChildren(
        h('p', { class: 'library-note is-warning', textContent: this.error ?? '' }),
      );
      this.footer.replaceChildren();
      return;
    }
    if (!this.state.editable) {
      this.body.replaceChildren(
        h('p', {
          class: 'library-note',
          textContent:
            'Extrude funciona en modo compartido: las claves de IA las administra quien gestiona el servidor.',
        }),
      );
      this.footer.replaceChildren();
      return;
    }

    const inputs = new Map<string, HTMLInputElement>();
    const list = h('div', { class: 'generate-step' });
    for (const item of PROVIDERS) {
      const configured = Boolean(this.state.keys[item.key]);
      const input = h('input', {
        class: 'input',
        type: 'password',
        placeholder: configured ? '•••••••• (guardada — escribe para sustituir)' : item.placeholder,
        attrs: { autocomplete: 'off', spellcheck: 'false', 'aria-label': item.title },
      });
      inputs.set(item.key, input);
      const row = h(
        'div',
        { class: 'generate-suggestion' },
        h(
          'div',
          { class: 'mat-row-actions' },
          h('strong', { textContent: item.title }),
          h('span', {
            class: `lib-badge ${configured ? 'is-ok' : 'is-warn'}`,
            textContent: configured ? 'Configurada' : 'Sin configurar',
          }),
        ),
        h('p', { class: 'library-note', textContent: item.desc }),
        h(
          'div',
          { class: 'mat-row-actions' },
          input,
          configured
            ? button({
                label: 'Borrar',
                variant: 'ghost',
                size: 'sm',
                onClick: () => void this.save({ [item.key]: '' }),
              })
            : null,
        ),
      );
      list.append(row);
    }

    this.body.replaceChildren(
      list,
      h('p', {
        class: 'library-note',
        textContent:
          'Las claves nunca se muestran de nuevo ni salen hacia ningún servidor que no sea su propio proveedor.',
      }),
    );

    const saveBtn = button({
      label: this.saving ? 'Guardando…' : 'Guardar claves',
      icon: 'check',
      variant: 'primary',
      onClick: () => {
        const updates: Record<string, string> = {};
        for (const [key, el] of inputs) {
          const val = el.value.trim();
          if (val) updates[key] = val;
        }
        if (Object.keys(updates).length === 0) {
          this.error = 'Escribe al menos una clave nueva para guardar.';
          this.render();
          return;
        }
        void this.save(updates);
      },
    });
    saveBtn.disabled = this.saving;
    this.footer.replaceChildren(
      h('span', {
        class: `generate-status${this.error ? ' is-error' : ''}`,
        textContent: this.error ?? 'Se aplican al instante sin reiniciar Extrude.',
        attrs: { role: 'status' },
      }),
      saveBtn,
    );
  }
}
