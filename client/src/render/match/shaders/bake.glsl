#version 300 es
// Draws the pitch markings and their glow into a texture, once. Every floor shares it.
precision highp float;
in vec2 uv;
out vec4 A;                        // light strip, near glow, wide glow
const vec2 H = vec2(525., 340.);
vec3 lit;

void strip(float d, float w) {
  w *= .82;
  lit.x = max(lit.x, smoothstep(w + .7, w - .7, d));
  lit.y += w * exp(-d / 5.5) * .11; lit.z += w * exp(-d / 26.) * .022;
}
float box(vec2 p, vec2 c, vec2 h) { vec2 q = abs(p - c) - h; return abs(length(max(q, 0.)) + min(max(q.x, q.y), 0.)); }
float seg(vec2 p, vec2 a, vec2 b) { vec2 q = p - a, e = b - a; return length(q - e * clamp(dot(q, e) / dot(e, e), 0., 1.)); }

// Every marking of a real pitch, as a distance and a width.
void marks(vec2 p) {
  vec2 q = abs(p);
  float touch = box(p, vec2(0), H);
  if (q.y < 60. ) touch = min(length(q - vec2(H.x, 60.)), abs(q.y - H.y));
  // The corners are cut across, 25 along each wall: Field.CORNER_CUT.
  vec2 k = H - q;
  if (min(k.x, k.y) < 40. && max(k.x, k.y) < 60.) touch = min(seg(k, vec2(25, 0), vec2(0, 25)), min(seg(k, vec2(25, 0), vec2(99, 0)), seg(k, vec2(0, 25), vec2(0, 99))));
  float goal = min(seg(q, vec2(525, 60), vec2(575, 60)), seg(q, vec2(575, 60), vec2(575, 0)));
  float mouth = seg(q, vec2(525, 0), vec2(525, 60));
  float mid = seg(q, vec2(0, 91.5), vec2(0, 340));
  float inner = seg(q, vec2(0, 0), vec2(0, 91.5));
  float ring = abs(length(p) - 91.5);
  float area = min(seg(q, vec2(360, 0), vec2(360, 201.6)), seg(q, vec2(360, 201.6), vec2(525, 201.6)));
  float six = min(seg(q, vec2(470, 0), vec2(470, 91.6)), seg(q, vec2(470, 91.6), vec2(525, 91.6)));
  vec2 s = q - vec2(415, 0);
  float r = length(s), arc = q.x < 360. ? abs(r - 91.5) : 1e3;
  float bow = smoothstep(.60, 1., -s.x / max(r, 1.));       // 1 at the middle of the D, 0 at its tips
  float spot = length(s), kick = length(p);
  float wT = 2.6, wM = 1.3, wR = 3.6, wA = 1.5, wS = 1.1, wB = mix(1., 3.2, bow);
  strip(touch, wT); strip(goal, 2.); strip(mouth, 1.2); strip(mid, wM); strip(inner, 1.);
  strip(ring, wR); strip(area, wA); strip(six, wS); strip(arc, wB);
  strip(max(spot - 2.5, 0.), 1.2); strip(max(kick - 4., 0.), 1.4);
}
void main() {
  lit = vec3(0); marks((uv * 2. - 1.) * vec2(640, 426.667));
  A = vec4(lit.x, sqrt(clamp(lit.yz, 0., 1.)), 1);
}
