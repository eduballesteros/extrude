import { type Camera, Matrix4 } from 'three';

/** Omite el dibujo si ni la cámara ni el estado visual han cambiado. */
export class RenderDemand {
  cameraChanged = false;
  private dirty = true;
  private readonly world = new Matrix4();
  private readonly projection = new Matrix4();

  invalidate(): void {
    this.dirty = true;
  }

  consume(camera: Camera): boolean {
    camera.updateMatrixWorld();
    this.cameraChanged =
      !this.world.equals(camera.matrixWorld) || !this.projection.equals(camera.projectionMatrix);
    const changed = this.dirty || this.cameraChanged;
    this.dirty = false;
    this.world.copy(camera.matrixWorld);
    this.projection.copy(camera.projectionMatrix);
    return changed;
  }
}
