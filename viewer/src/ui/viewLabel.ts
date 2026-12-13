import type { App } from '../app';
import type { ViewManager } from '../views/viewManager';
import { h } from './dom';

const PROJECTION = { perspective: 'Perspectiva', orthographic: 'Ortográfica' } as const;

/**
 * Título de la vista en la esquina del visor, como en las aplicaciones CAD: proyección y vista
 * guardada activa. Al pulsarlo alterna perspectiva y ortográfica.
 */
export class ViewLabel {
  readonly element: HTMLButtonElement;

  constructor(
    private readonly app: App,
    private readonly views: ViewManager,
  ) {
    this.element = h('button', {
      type: 'button',
      class: 'view-label',
      title: 'Cambiar entre perspectiva y ortográfica',
    });
    this.element.addEventListener('click', () => {
      const camera = this.app.state.camera;
      camera.type = camera.type === 'perspective' ? 'orthographic' : 'perspective';
      this.app.applyCamera();
      this.update();
    });
    app.on('state', () => this.update());
    app.on('model', () => this.update());
    views.on(() => this.update());
    this.update();
  }

  private update(): void {
    const active = this.views.views.find((view) => view.id === this.views.activeId);
    const parts: string[] = [PROJECTION[this.app.state.camera.type]];
    if (active) parts.push(active.name);
    this.element.textContent = parts.join(' · ');
  }
}
