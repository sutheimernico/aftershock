/** 2D canvases next to the WebGL map. */

function rendererIsSoftware(): boolean {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return true;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return /swiftshader|llvmpipe|softpipe|basic render/i.test(name);
}

let software: boolean | undefined;

/**
 * Without a graphics card, Chromium emulates one. An accelerated 2D canvas on top of a WebGL canvas then stalls the
 * compositor within a second or two: no more frames, the page looks frozen. Drawing the 2D part on the CPU avoids it.
 */
export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  software ??= rendererIsSoftware();
  return canvas.getContext("2d", { willReadFrequently: software })!;
}
