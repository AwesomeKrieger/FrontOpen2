#version 300 es
precision highp float;

uniform sampler2D uDistrictTex; // RGBA8 — R,G = district index+1 (LE16), B,A = owner smallID (LE16)
uniform sampler2D uPalette;     // shared RGBA32F player palette (smallID -> territory color)
uniform vec2 uMapSize;
uniform float uEdgeAlpha;
uniform float uFillAlpha;

in vec2 vWorldPos;
out vec4 fragColor;

uint districtIndexAt(ivec2 tc) {
  vec4 s = texelFetch(uDistrictTex, tc, 0);
  return uint(s.r) + (uint(s.g) << 8u);
}

void main() {
  ivec2 tc = ivec2(floor(vWorldPos));
  ivec2 size = ivec2(uMapSize);
  if (tc.x < 0 || tc.y < 0 || tc.x >= size.x || tc.y >= size.y) discard;

  uint idx = districtIndexAt(tc);
  if (idx == 0u) discard;

  vec4 self = texelFetch(uDistrictTex, tc, 0);
  uint owner = uint(self.b) + (uint(self.a) << 8u);

  // Border tile: any in-bounds 4-neighbour belongs to a different district
  // (or to none — the outer silhouette counts as an edge too).
  bool edge = false;
  ivec2 dirs[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
  for (int i = 0; i < 4; i++) {
    ivec2 nc = tc + dirs[i];
    if (nc.x < 0 || nc.y < 0 || nc.x >= size.x || nc.y >= size.y) continue;
    if (districtIndexAt(nc) != idx) {
      edge = true;
      break;
    }
  }

  float u = (float(owner) + 0.5) / float(PALETTE_SIZE);
  // Edge tiles use the darker palette row (the pattern-secondary border
  // color) so the outline reads on light terrain; the faint interior fill
  // uses the territory color.
  vec4 color = texture(
    uPalette,
    vec2(u, edge ? 0.75 : 0.25)
  );
  fragColor = vec4(color.rgb, edge ? uEdgeAlpha : uFillAlpha);
}
