#version 300 es
precision highp float;
uniform sampler2D uA, uTrail, uCrowd;
uniform vec2 uMid;            // centre of the canvas, in pixels
uniform float uZoom, uTime;
uniform vec3 uGlow, uEdge;    // colour of the markings, colour of the boundary
uniform vec4 uMen[6];         // x, y, team (0 orange, 1 blue), 1 when it is yours
uniform vec2 uFace[6];
uniform vec3 uBall;
uniform mat3 uSpin;
uniform vec4 uWave;           // x of the goal, radius, strength, team
out vec4 o;
const vec3 ORANGE = vec3(1., .36, .04), BLUE = vec3(.08, .34, 1.), COOL = vec3(.80, .95, 1.);
const float BR = 10., PI = 3.14159265;
float unit;                   // pitch units per pixel
vec3 team(float t) { return t < .5 ? ORANGE : BLUE; }
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }

