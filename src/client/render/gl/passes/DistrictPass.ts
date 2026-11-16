/**
 * DistrictPass — garrison "Landkreise" overlay.
 *
 * Draws one textured full-map quad: the CPU side fills an RGBA8 texel per
 * tile with the tile's district index (+ owner smallID), and the shader
 * brightens border tiles (any 4-neighbour in another district) and faintly
 * tints district interiors with the garrison owner's palette color.
 *
 * The data is computed in DistrictOverlayController from the shared pure
 * district math in @openfront/engine-lib, so the drawn borders match the
 * engine's operative districts tile for tile. Uploads only happen when the
 * garrison set (ids + positions) changes — district membership never depends
 * on tile ownership.
 */

import type { RenderSettings } from "../RenderSettings";
import { getPaletteSize } from "../utils/ColorUtils";
import {
  createMapQuad,
  createProgram,
  createTexture2D,
  shaderSrc,
} from "../utils/GlUtils";

import districtFragSrc from "../shaders/map-overlay/district.frag.glsl?raw";
import overlayVertSrc from "../shaders/map-overlay/overlay.vert.glsl?raw";

export class DistrictPass {
  private gl: WebGL2RenderingContext;
  private mapW: number;
  private mapH: number;

  private program: WebGLProgram;
  private uCamera: WebGLUniformLocation;
  private uMapSize: WebGLUniformLocation;
  private uEdgeAlpha: WebGLUniformLocation;
  private uFillAlpha: WebGLUniformLocation;

  private vao: WebGLVertexArrayObject;
  private paletteTex: WebGLTexture;
  private districtTex: WebGLTexture;

  /** Whether uDistrictTex currently holds data worth drawing. */
  private hasData = false;

  constructor(
    gl: WebGL2RenderingContext,
    mapW: number,
    mapH: number,
    paletteTex: WebGLTexture,
    private settings: RenderSettings,
  ) {
    this.gl = gl;
    this.mapW = mapW;
    this.mapH = mapH;
    this.paletteTex = paletteTex;

    this.program = createProgram(
      gl,
      overlayVertSrc,
      shaderSrc(districtFragSrc, { PALETTE_SIZE: getPaletteSize() }),
      "DistrictPass",
    );
    this.uCamera = gl.getUniformLocation(this.program, "uCamera")!;
    this.uMapSize = gl.getUniformLocation(this.program, "uMapSize")!;
    this.uEdgeAlpha = gl.getUniformLocation(this.program, "uEdgeAlpha")!;
    this.uFillAlpha = gl.getUniformLocation(this.program, "uFillAlpha")!;
    gl.useProgram(this.program);
    gl.uniform1i(gl.getUniformLocation(this.program, "uDistrictTex"), 0);
    gl.uniform1i(gl.getUniformLocation(this.program, "uPalette"), 1);

    this.districtTex = createTexture2D(gl, {
      width: mapW,
      height: mapH,
      internalFormat: gl.RGBA8,
      format: gl.RGBA,
      type: gl.UNSIGNED_BYTE,
      data: null,
      filter: gl.NEAREST,
    });

    this.vao = createMapQuad(gl, mapW, mapH);
  }

  /**
   * Replaces the district data. `data` is mapW×mapH RGBA bytes: R,G = district
   * index + 1 (0 = none), B,A = owner smallID. null clears the overlay.
   */
  setDistrictData(data: Uint8Array | null): void {
    const gl = this.gl;
    if (data === null) {
      this.hasData = false;
      return;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.districtTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      this.mapW,
      this.mapH,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      data,
    );
    this.hasData = true;
  }

  draw(cameraMatrix: Float32Array): void {
    if (!this.hasData) return;
    const gl = this.gl;

    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
    gl.uniform2f(this.uMapSize, this.mapW, this.mapH);
    gl.uniform1f(this.uEdgeAlpha, this.settings.mapOverlay.districtEdgeAlpha);
    gl.uniform1f(this.uFillAlpha, this.settings.mapOverlay.districtFillAlpha);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.districtTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
    gl.deleteTexture(this.districtTex);
  }
}
