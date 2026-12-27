/*
  The ball and the hexagon wall behind the login and main pages. It knows nothing
  about the page: tell it which screen is showing and it does the rest.

    const scene = new BallScene(canvas, { colour: "cyan" });
    scene.ok                                    false without WebGL; the page must still work without it
    scene.layout(place)                         where the page wants the ball, and where its words are
    scene.show({ view: "home", choice: 1 })     any field of BallScreen; the ones left out keep their value
    scene.pointer(x, y) / scene.pointerOut()    pointer position, -1 to 1 each way, y up
    scene.grab(x, y) / scene.release()          dragging the ball, in pixels
    scene.setColour("orange")
    scene.pause() / scene.resume()              stop and start drawing, for example during a match
    scene.destroy()                             stop for good and free the graphics memory
*/

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

// Small vector and quaternion helpers.
const V = {
    add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    mul: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a: Vec3, b: Vec3): Vec3 => [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ],
    norm: (a: Vec3): Vec3 => {
        const l = Math.hypot(a[0], a[1], a[2]) || 1;
        return [a[0] / l, a[1] / l, a[2] / l];
    },
    mix: (a: Vec3, b: Vec3, t: number): Vec3 => [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ],
};

const Q = {
    axis: (a: Vec3, t: number): Quat => {
        const s = Math.sin(t / 2);
        return [a[0] * s, a[1] * s, a[2] * s, Math.cos(t / 2)];
    },
    mul: (a: Quat, b: Quat): Quat => [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ],
    rot: (q: Quat, v: Vec3): Vec3 => {
        const u: Vec3 = [q[0], q[1], q[2]];
        const t = V.mul(V.cross(u, v), 2);
        return V.add(V.add(v, V.mul(t, q[3])), V.cross(u, t));
    },
    between: (a: Vec3, b: Vec3): Quat => {
        const c = V.cross(a, b);
        const w = 1 + V.dot(a, b);
        if (w < 1e-4) return [0, 1, 0, 0];
        const l = Math.hypot(c[0], c[1], c[2], w);
        return [c[0] / l, c[1] / l, c[2] / l, w / l];
    },
    slerp: (a: Quat, b: Quat, t: number): Quat => {
        const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
        const s = d < 0 ? -1 : 1;
        const r = a.map((v, i) => v + (b[i] * s - v) * t);
        const l = Math.hypot(r[0], r[1], r[2], r[3]);
        return [r[0] / l, r[1] / l, r[2] / l, r[3] / l];
    },
};

export type BallColour = "cyan" | "orange" | "green" | "yellow";

// The ball's four colours. Change DEFAULT_COLOUR to change the ball everywhere.
export const BALL_COLOURS: Record<BallColour, { name: string; css: string; seam: Vec3 }> = {
    cyan: { name: "Cyan", css: "#78dcee", seam: [0.42, 0.8, 0.88] },
    orange: { name: "Orange", css: "#f0781e", seam: [0.9, 0.41, 0.1] },
    green: { name: "Green", css: "#52e05a", seam: [0.29, 0.84, 0.32] },
    yellow: { name: "Yellow", css: "#f0cc34", seam: [0.91, 0.76, 0.17] },
};
export const DEFAULT_COLOUR: BallColour = "cyan";

// Every other colour in the scene, as red, green and blue from 0 to 1.
const C = {
    // The ball's hexagons and pentagons.
    six: [0.03, 0.034, 0.042] as Vec3,
    five: [0.058, 0.066, 0.08] as Vec3,
    // Team panels, and how far the other panels step back when teams show.
    orange: [0.62, 0.25, 0.05] as Vec3,
    blue: [0.17, 0.36, 0.6] as Vec3,
    orangeLine: [1, 0.46, 0.13] as Vec3,
    blueLine: [0.36, 0.66, 1] as Vec3,
    calm: [0.03, 0.034, 0.042] as Vec3,
    back: 0.5,
    // Light on the ball.
    key: [1, 1.02, 1.05] as Vec3,
    rim: [0.36, 0.43, 0.5] as Vec3,
    shine: [0.62, 0.7, 0.78] as Vec3,
    gloss: 1,
    // Haze and dust.
    lo: [0.034, 0.039, 0.047] as Vec3,
    mid: [0.04, 0.047, 0.057] as Vec3,
    dust: [0.62, 0.72, 0.8] as Vec3,
    // Unlit tiles.
    wall0: [0.026, 0.03, 0.037] as Vec3,
    wall1: [0.048, 0.055, 0.066] as Vec3,
    low: [0.07, 0.08, 0.1] as Vec3,
    // Light under the pointer, dimming behind words.
    mouse: [0.03, 0.036, 0.044] as Vec3,
    hush: "0.36",
    // Tile lights, in blending order.
    neon: [
        [0.95, 0.4, 0.08],
        [0.92, 0.76, 0.16],
        [0.74, 0.88, 0.96],
        [0.12, 0.72, 0.88],
        [0.22, 0.82, 0.3],
    ] as Vec3[],
    // Game of Life generations a second.
    rate: 6,
};
const glv = (a: Vec3): string => `vec3(${a.map((v) => v.toFixed(3)).join(",")})`;

// The wall is measured in units. The page is always this many tall from its middle to its top.
const HALF_HEIGHT = 4.5;
/** Where the camera sits, with the ball's centre at 0. */
const EYE: Vec3 = [0, 0.5, 6.2];
/** On the main menu the chosen panel turns to its item: two on the left, two on the right. */
const TOWARDS_ITEM = [
    V.norm([-0.75, 0.38, 0.75]),
    V.norm([0.75, 0.38, 0.75]),
    V.norm([-0.75, -0.3, 0.75]),
    V.norm([0.75, -0.3, 0.75]),
];
/** In match history it turns to the list on the right. */
const TOWARDS_LIST = V.norm([0.45, 0.05, 1]);
/** How many areas of words the wall can dim behind. The shader has the same number. */
const MAX_WORDS = 8;
/** How briskly the ball moves to its place on a new page. At 6.5 it takes about a second. */
const STIFFNESS = 6.5;
const IDLE_AFTER_MS = 60_000;

// The Game of Life grid. Both sizes are powers of two, so the texture can repeat.
const COLS = 128;
const ROWS = 64;

export type BallView =
    | "closed"
    | "loose"
    | "home"
    | "create"
    | "join"
    | "history"
    | "lobby"
    | "score";

/** A panel in a team's colour: a seat in the lobby, or a goal. */
export interface Seat {
    /** 1 orange, on the left. 2 blue, on the right. */
    team: 1 | 2;
    /** 0 dark, 1 raised, 2 highest and brightest. */
    state: 0 | 1 | 2;
}

export interface BallScreen {
    view: BallView;
    /** Letters typed on this screen: closes the loose ball, lifts panels when joining. */
    typed: number;
    /** A light runs round the loose ball while the page is working. */
    busy: boolean;
    /** Menu item, 0 to 3. */
    choice: number;
    /** Row in match history. */
    match: number;
    /** That row's panel colour: 0 the ball's own, 1 orange, 2 blue. */
    team: 0 | 1 | 2;
    /** Players a side: 1, 2 or 3. */
    teamSize: number;
    /** In the lobby, every place for a player. For a score, every goal. */
    seats: Seat[];
}

/** Where the page wants the ball. All in CSS pixels. */
export interface BallPlace {
    width: number;
    height: number;
    /** The ball's centre and radius. */
    x: number;
    y: number;
    r: number;
    /** Areas of words, which the wall dims behind: centre x and y, half the width and half the height. */
    words: Words[];
}

export type Words = [number, number, number, number];

/** Where the ball is now, on its way to where the page wants it. */
export interface BallSpot {
    x: number;
    y: number;
    r: number;
    /** True once it is there, or as good as. */
    settled: boolean;
}

export interface BallSceneOptions {
    /** Called with every picture drawn, so things around the ball can move with it. */
    onMove?: (spot: BallSpot) => void;
    colour?: BallColour;
    /** Called when WebGL is lost or comes back while the page is open. */
    onAvailable?: (ok: boolean) => void;
}

interface PanelShape {
    c: Vec3;
    pts: Vec3[];
    five: boolean;
}

interface Panel {
    c: Vec3;
    five: boolean;
    /** Where the panel's triangles start in the vertex buffer, and how many vertices it has. */
    first: number;
    n: number;
    ax: Vec3;
    ph: number;
    /** From 0 to 1. The loose ball closes in this order, and later panels stand further out. */
    order: number;
    /** How far the panel stands out while the ball is loose. */
    far: number;
    lift: number;
    push: Vec3;
    pv: Vec3;
    lit: number;
    rest: Vec3;
    tint: Vec3;
    line: Vec3;
}

interface Program {
    p: WebGLProgram;
    u: Record<string, WebGLUniformLocation | null>;
    a: (name: string) => number;
}

interface Plan {
    /** The turn to settle on, or null to keep turning slowly. */
    q: Quat | null;
    /** Lifted panels: how far, which team colour, and how brightly they're lit. */
    up: Map<Panel, [number, 0 | 1 | 2, number]>;
    /** Loose panels: how far each stands out. */
    far: Map<Panel, number>;
}

interface Graphics {
    gl: WebGLRenderingContext;
    room: Program;
    skin: Program;
    dust: Program;
    panels: WebGLBuffer;
    quad: WebGLBuffer;
    motes: WebGLBuffer;
    life: WebGLTexture;
}

/** The ball's 12 pentagons and 20 hexagons, on a sphere of radius 1. */
function panelShapes(): PanelShape[] {
    const p = (1 + Math.sqrt(5)) / 2;
    const v: Vec3[] = [];
    for (const a of [-1, 1]) for (const b of [-p, p]) v.push([0, a, b], [a, b, 0], [b, 0, a]);

    const adj = (i: number, j: number): boolean => {
        const d = V.add(v[i], V.mul(v[j], -1));
        return Math.abs(V.dot(d, d) - 4) < 0.01;
    };
    const third = (i: number, j: number): Vec3 =>
        V.norm(V.add(V.mul(v[i], 2 / 3), V.mul(v[j], 1 / 3)));
    const ring = (centre: Vec3, pts: Vec3[], five: boolean): PanelShape => {
        const n = V.norm(centre);
        const u = V.norm(V.add(pts[0], V.mul(n, -V.dot(pts[0], n))));
        const w = V.cross(n, u);
        const angle = (q: Vec3) => Math.atan2(V.dot(q, w), V.dot(q, u));
        return { c: n, pts: [...pts].sort((a, b) => angle(a) - angle(b)), five };
    };

    const out: PanelShape[] = [];
    const all = [...Array(12).keys()];
    for (const i of all) {
        out.push(ring(v[i], all.filter((j) => adj(i, j)).map((j) => third(i, j)), true));
    }
    for (let i = 0; i < 12; i++) {
        for (let j = i + 1; j < 12; j++) {
            for (let k = j + 1; k < 12; k++) {
                if (!adj(i, j) || !adj(j, k) || !adj(i, k)) continue;
                const corners = [
                    third(i, j), third(j, i), third(j, k),
                    third(k, j), third(k, i), third(i, k),
                ];
                out.push(ring(V.add(V.add(v[i], v[j]), v[k]), corners, false));
            }
        }
    }
    return out;
}

/** Adds one padded leather panel to `data`: a domed face with a soft edge, its sides and its back. */
function addPanelMesh(p: PanelShape, data: number[]): { first: number; n: number } {
    const N = 9;
    const K = 6;
    const first = data.length / 7;
    const n = p.pts.length;
    const at = (e: number, a: number, r: number): Vec3 =>
        V.norm(V.mix(p.c, V.mix(p.pts[e], p.pts[(e + 1) % n], a), r * 0.965));
    const top = (e: number, a: number, r: number): Vec3 =>
        V.mul(at(e, a, r), 1 + 0.035 * (1 - Math.pow(r, 6)) - 0.02 * Math.pow(r, 14));
    const normal = (e: number, a: number, r: number): Vec3 => {
        const q = at(e, a, r);
        const o = V.add(q, V.mul(p.c, -V.dot(q, p.c)));
        return V.norm(V.add(q, V.mul(V.norm(o), 1.1 * Math.pow(r, 9))));
    };
    const put = (P: Vec3, M: Vec3, r: number) => data.push(...P, ...M, r);

    for (let e = 0; e < n; e++) {
        for (let i = 0; i < K; i++) {
            const a0 = i / K;
            const a1 = (i + 1) / K;
            for (let j = 0; j < N; j++) {
                const r0 = Math.pow(j / N, 0.7);
                const r1 = Math.pow((j + 1) / N, 0.7);
                const corners = [[a0, r0], [a0, r1], [a1, r1], [a0, r0], [a1, r1], [a1, r0]];
                for (const [a, r] of corners) put(top(e, a, r), normal(e, a, r), r);
            }
            const side = V.norm(V.add(V.mix(p.pts[e], p.pts[(e + 1) % n], 0.5), V.mul(p.c, -1)));
            const T0 = top(e, a0, 1);
            const T1 = top(e, a1, 1);
            const B0 = V.mul(at(e, a0, 1), 0.87);
            const B1 = V.mul(at(e, a1, 1), 0.87);
            for (const q of [T0, B0, B1, T0, B1, T1]) put(q, side, 2);
            for (const q of [B0, V.mul(p.c, 0.87), B1]) put(q, V.mul(p.c, -1), 0);
        }
    }
    return { first, n: data.length / 7 - first };
}

const HAZE = `
vec3 haze(vec2 uv){ vec3 lo=${glv(C.lo)}, mid=${glv(C.mid)}; float h=exp(-pow((uv.y-.10)*2.1,2.)); float s=exp(-dot((uv-vec2(.36,.14))*vec2(.75,1.2),(uv-vec2(.36,.14))*vec2(.75,1.2))); return lo+mid*h*(.42+.58*s); }
float grain(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453)/255.; }`;

// The wall is flat, like a print behind the ball. The ball's centre is at 'home'.
const WALL = `
// The Game of Life on lit tiles, mirrored about the ball.
uniform sampler2D life;
float chance(vec2 i){ vec3 h=fract(vec3(i.xyx)*vec3(.1031,.1030,.0973)); h+=dot(h,h.yzx+33.33); return fract((h.x+h.y)*h.z); }
// The film's five lights, in an order where every step between neighbours is a clean one.
vec3 light(float k){ k=clamp(k,0.,1.)*4.; vec3 a=${glv(C.neon[0])}, b=${glv(C.neon[1])}, c=${glv(C.neon[2])}, d=${glv(C.neon[3])}, e=${glv(C.neon[4])};
  return k<1.?mix(a,b,k):k<2.?mix(b,c,k-1.):k<3.?mix(c,d,k-2.):mix(d,e,k-3.); }
vec3 back(vec2 p,vec2 home){
  vec2 g=(p-home)*vec2(1.,-1.), id, at, e; float tile, core, facet=0.;
  // Flat-topped hexagons, like the ball's own panels.
  vec2 q=g/.150; vec3 h=vec3(q.x*.66667,0.,-q.x*.33333+q.y*.57735); h.y=-h.x-h.z; vec3 n=floor(h+.5), d=abs(n-h);
  if(d.x>d.y&&d.x>d.z) n.x=-n.y-n.z; else if(d.y<=d.z) n.z=-n.x-n.y;
  at=vec2(1.5*n.x,1.73205*(n.z+n.x*.5)); e=q-at; id=vec2(n.x,n.z+(n.x-mod(n.x,2.))*.5); vec2 a=abs(e);
  float edge=max(a.y,a.x*.86603+a.y*.5); tile=1.-smoothstep(.745,.800,edge); core=1.-edge; at*=.150;
  facet=chance(id*7.+floor(atan(e.y,e.x)/1.0472)+3.)-.5; vec2 cell=id;
  vec2 key=vec2(abs(at.x)*50.,id.y); float own=chance(floor(key+.5));
  vec4 L=texture2D(life,(cell+vec2(64.,32.)+.5)/vec2(128.,64.)); float on=L.r;
  vec3 stone=mix(${glv(C.wall0)},${glv(C.wall1)},smoothstep(-6.,5.,p.y));
  // Every tile has its own tone, and a slow light rolls over them like cloth.
  float roll=sin(at.x*.55+at.y*.8+t*.16+sin(at.y*.6-t*.11)*1.3);
  vec3 c=stone*(.89+.23*own+.055*roll+facet*.05); c=mix(c,c*.6+${glv(C.low)}*.4,.16*step(.72,own));
  // A lit tile glows from behind: brighter in the middle, with a little light in the gap around it.
  // Its colour comes from a wide, slow drift across the wall, so neighbours are close and nothing jumps.
  vec2 far=vec2(abs(at.x),at.y); float k=.5+.34*sin(far.x*.36+t*.045+1.6*sin(far.y*.24-t*.031))+.26*sin(far.y*.44-far.x*.20-t*.037+2.1)+(own-.5)*.06;
  vec3 warm=light(k)*(.62+.38*L.g);
  c=mix(stone*.78,c,tile);
  // Between the lit tiles the wall keeps a faint tint, stronger the closer it is to a light.
  float spill=L.b*.773; spill*=spill; c+=light(k)*(.060+.80*spill)*mix(.60,1.,tile)*(.82+.36*own)*(1.-.6*on);
  return c+(warm-c)*on*.92*mix(.12,.30+.16*core,tile); }`;

const ROOM_VERTEX = `attribute vec2 q; varying vec2 uv; void main(){ uv=q; gl_Position=vec4(q,0.,1.); }`;
// 'half_w' is half the window in wall units.
const ROOM_FRAGMENT = `${HAZE}
varying vec2 uv; uniform vec2 home; uniform float half_w; uniform vec4 words[${MAX_WORDS}]; uniform vec3 mouse; uniform float t;
${WALL}
void main(){
  vec2 p=uv*vec2(half_w,${HALF_HEIGHT.toFixed(1)}); vec3 c=back(p,home);
  // A little light under the pointer.
  c+=${glv(C.mouse)}*.55*exp(-dot(p-mouse.xy,p-mouse.xy)*.35)*mouse.z;
  // The wall quietens behind words, wherever the page has put them.
  float q=0.; for(int i=0;i<${MAX_WORDS};i++){ vec2 d=max(abs(p-words[i].xy)-words[i].zw,0.); q=max(q,exp(-dot(d,d)*1.1)*step(.01,words[i].z)); }
  c=mix(c,mix(mix(${glv(C.wall0)},${glv(C.wall1)},.5),c,${C.hush}),q*.95);
  gl_FragColor=vec4(c+grain(gl_FragCoord.xy+fract(t)),1.); }`;

const SKIN_VERTEX = `attribute float edge; varying float ed; attribute vec3 pos; attribute vec3 nor; uniform mat4 vp; uniform vec4 turn; uniform vec3 c; uniform vec3 at; varying vec3 n; varying vec3 w;
vec3 rot(vec4 q,vec3 v){ vec3 t=2.*cross(q.xyz,v); return v+q.w*t+cross(q.xyz,t); }
void main(){ ed=edge; w=rot(turn,pos-c)+at; n=rot(turn,nor); gl_Position=vp*vec4(w,1.); }`;
const SKIN_FRAGMENT = `${HAZE}
varying float ed; uniform vec3 line; uniform float gloss; varying vec3 n; varying vec3 w; uniform vec3 eye; uniform vec3 tint; uniform float lit; uniform vec3 lamp; uniform vec2 res;
void main(){ vec3 N=normalize(n), E=normalize(eye-w); vec3 L=normalize(vec3(-.55,.8,.55));
  float k=max(0.,dot(N,L)*.62+.38); k*=k; float sky=.5+.5*N.y; float f=pow(1.-max(0.,dot(N,E)),3.);
  vec3 toL=lamp-w; float p=max(0.,dot(N,normalize(toL))*.7+.3)/(1.+dot(toL,toL)*.55);
  float sp=pow(max(0.,dot(N,normalize(L+E))),26.);
  vec3 c=tint*(${glv(C.key)}*k*1.05+sky*.20+p*.42)+${glv(C.rim)}*f*.34*(.35+sky)+${glv(C.shine)}*sp*.10; c+=tint*lit*.20;
  // Black glass: one soft window of light, and a thin lit line just inside each edge.
  vec3 R=reflect(-E,N); c+=gloss*(vec3(.10,.115,.14)*smoothstep(.25,.95,R.y)+vec3(.20,.22,.25)*pow(max(0.,dot(R,L)),40.));
  float bar=ed>1.5?.16:smoothstep(.785,.805,ed)*(1.-smoothstep(.835,.855,ed)), halo=ed>1.5?0.:.13*smoothstep(.45,.80,ed)*(1.-smoothstep(.84,1.,ed)); c=mix(c,line,bar)+line*halo;
  vec2 uv=gl_FragCoord.xy/res*2.-1.; float far=1.-exp(-max(0.,eye.z-w.z-5.6)*.26);
  c=mix(c,haze(uv),clamp(far,0.,.86));
  gl_FragColor=vec4(c+grain(gl_FragCoord.xy),1.); }`;

const DUST_VERTEX = `attribute vec3 pos; uniform mat4 vp; uniform float size; varying float a; void main(){ gl_Position=vp*vec4(pos,1.); gl_PointSize=size/gl_Position.w; a=.30/(1.+abs(gl_Position.w-6.)*.4); }`;
const DUST_FRAGMENT = `varying float a; void main(){ float d=length(gl_PointCoord-.5)*2.; gl_FragColor=vec4(${glv(C.dust)},a*smoothstep(1.,.0,d)); }`;

function compile(gl: WebGLRenderingContext, vertex: string, fragment: string): Program {
    const p = gl.createProgram();
    const parts: [number, string][] = [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]];
    for (const [type, source] of parts) {
        const shader = gl.createShader(type);
        if (!shader) throw new Error("Could not create a shader");
        gl.shaderSource(shader, `precision highp float;\n${source}`);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            throw new Error(gl.getShaderInfoLog(shader) || "Could not compile a shader");
        }
        gl.attachShader(p, shader);
        gl.deleteShader(shader);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(p) || "Could not link the shaders");
    }

    const u: Program["u"] = {};
    const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
        const info = gl.getActiveUniform(p, i);
        if (info) u[info.name] = gl.getUniformLocation(p, info.name);
    }
    return { p, u, a: (name) => gl.getAttribLocation(p, name) };
}

/** Fills up the list of words, so there are always the same number to ease between. */
function padWords(words: Words[], x: number, y: number): Words[] {
    return Array.from({ length: MAX_WORDS }, (_, i) => words[i] ?? [x, y, 0, 0]);
}

/** Repeatable random numbers from 0 to 1, so the ball and wall look the same on every visit. */
function randomFrom(seed: number): () => number {
    return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

export class BallScene {
    /** False without WebGL. The page must still work without the scene. */
    public ok = false;

    private readonly canvas: HTMLCanvasElement;
    private readonly onAvailable: ((ok: boolean) => void) | undefined;
    private readonly onMove: ((spot: BallSpot) => void) | undefined;
    private readonly motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    private readonly screen: BallScreen = {
        view: "closed",
        typed: 0,
        busy: false,
        choice: 0,
        match: 0,
        team: 0,
        teamSize: 2,
        seats: [],
    };
    private seam: Vec3;
    private graphics: Graphics | null = null;

    // The page. The ball eases from where it is to where the page wants it.
    private goal: BallPlace = {
        width: 1280, height: 720, x: 640, y: 360, r: 150, words: padWords([], 640, 360),
    };
    private place: BallPlace = { ...this.goal };
    /** How fast the ball is moving and growing, in pixels a second. */
    private speed = { x: 0, y: 0, r: 0 };
    private pixelRatio = 1;
    /** Lowered when the graphics card can't keep up. */
    private quality = 1;
    private slowFor = 0;

    // The ball.
    private panels: Panel[] = [];
    private byOrder: Panel[] = [];
    /** The panels in order round the ball, for the running light. */
    private track: Panel[] = [];
    private faces: Panel[] = [];
    private motes: Quat[] = [];
    private q: Quat = Q.axis(V.norm([0.4, 1, 0.1]), 0.6);
    private at: Vec3 = [0, 0, 0];
    private settle = 0;
    private spin: [number, number] = [0, 0];

    // The pointer.
    // Both run from -1 to 1 across the page, and are 0 when there is no pointer.
    private want: [number, number] = [0, 0];
    private ptr: [number, number] = [0, 0];
    private near = false;
    private mouse = 0;
    private drag: [number, number] | null = null;
    private dragged = -1e9;

    // Time.
    private t = 0;
    private pace = 1;
    private prev = 0;
    private touched = 0;
    private raf = 0;
    private paused = false;
    private dead = false;

    // The Game of Life.
    private readonly random = randomFrom(7);
    private cells = new Uint8Array(COLS * ROWS);
    private nextCells = new Uint8Array(COLS * ROWS);
    private readonly age = new Uint8Array(COLS * ROWS);
    private readonly glow = new Float32Array(COLS * ROWS);
    private spill = new Float32Array(COLS * ROWS);
    private nextSpill = new Float32Array(COLS * ROWS);
    private readonly pixels = new Uint8Array(COLS * ROWS * 4);
    private moteData = new Float32Array(0);
    private beat = 0;
    private leak = 0;
    private bornAt: [number, number] = [9, 9];
    private bornT = -9;

    constructor(canvas: HTMLCanvasElement, options: BallSceneOptions = {}) {
        this.canvas = canvas;
        this.onAvailable = options.onAvailable;
        this.onMove = options.onMove;
        this.seam = BALL_COLOURS[options.colour ?? DEFAULT_COLOUR].seam;

        const data = this.buildBall();
        this.moteData = new Float32Array(this.motes.length * 3);
        if (!this.connect(data)) return;

        for (let i = 0; i < 60; i++) this.colonyAnywhere();
        for (let i = 0; i < 70; i++) {
            this.generation();
            this.fade(0.16);
        }
        this.fitCanvas();
        for (let i = 0; i < 260; i++) this.step(1 / 40);

        this.motion.addEventListener("change", this.onMotionChange);
        document.addEventListener("visibilitychange", this.onVisibilityChange);
        canvas.addEventListener("webglcontextlost", this.onContextLost);
        canvas.addEventListener("webglcontextrestored", this.onContextRestored);
        this.paint();
        this.wake();
    }

    /* ---- What the page calls ---- */

    public show(next: Partial<BallScreen>): void {
        if (next.view === "home" && this.screen.view !== "home") this.settle = 0;
        Object.assign(this.screen, next);
        this.wake();
    }

    public setColour(colour: BallColour): void {
        this.seam = BALL_COLOURS[colour].seam;
        this.wake();
    }

    /** Moves the ball to where the page wants it: at once with `snap`, otherwise gently. */
    public layout(next: BallPlace, pixelRatio: number, snap = false): void {
        if (next.width < 1 || next.height < 1) return;
        this.goal = { ...next, words: padWords(next.words, next.x, next.y) };
        this.pixelRatio = Math.min(1.5, Math.max(1, pixelRatio));
        const resized = this.fitCanvas();
        if (snap) {
            this.place = { ...this.goal };
            this.speed = { x: 0, y: 0, r: 0 };
        } else {
            // Pages can be taller than each other. That changes the canvas, not where the ball is.
            this.place = { ...this.place, width: next.width, height: next.height };
        }
        // Resizing wipes the canvas, so draw again at once.
        if ((resized || snap) && !this.paused) this.paint();
        this.wake();
    }

    public pointer(x: number, y: number): void {
        // With reduced motion the picture stays still, so the pointer moves nothing.
        if (this.motion.matches) return;
        this.want = [x, y];
        this.near = true;
        this.wake();
    }

    public pointerOut(): void {
        if (!this.near) return;
        this.want = [0, 0];
        this.near = false;
        this.wake();
    }

    public grab(x: number, y: number): void {
        if (this.motion.matches) return;
        if (this.drag) {
            const dx = x - this.drag[0];
            const dy = y - this.drag[1];
            this.spin = [dy * 0.16 + this.spin[0] * 0.5, dx * 0.16 + this.spin[1] * 0.5];
        }
        this.drag = [x, y];
        this.dragged = performance.now();
        this.wake();
    }

    public release(): void {
        this.drag = null;
    }

    public pause(): void {
        this.paused = true;
        this.stop();
    }

    public resume(): void {
        if (!this.paused) return;
        this.paused = false;
        this.paint();
        this.wake();
    }

    public destroy(): void {
        this.pause();
        this.dead = true;
        this.motion.removeEventListener("change", this.onMotionChange);
        document.removeEventListener("visibilitychange", this.onVisibilityChange);
        this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
        this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
        this.graphics?.gl.getExtension("WEBGL_lose_context")?.loseContext();
        this.graphics = null;
        this.ok = false;
    }

    /** True when the picture is drawn once and doesn't move: without WebGL, or with reduced motion. */
    public get still(): boolean {
        return !this.ok || this.motion.matches;
    }

    /** Counts as activity: draws again if the scene had gone quiet. */
    public wake(): void {
        this.touched = performance.now();
        if (this.raf || this.dead || this.paused || document.hidden || !this.graphics) return;
        this.prev = this.touched;
        this.raf = requestAnimationFrame(this.frame);
    }

    /* ---- Drawing over time ---- */

    private readonly frame = (now: number): void => {
        this.raf = requestAnimationFrame(this.frame);
        const real = Math.max(0, (now - this.prev) / 1000);
        this.prev = now;

        // Reduced motion: jump straight to the finished picture and stop.
        if (this.motion.matches) {
            for (let i = 0; i < 200; i++) this.step(1 / 40, true);
            this.paint();
            this.stop();
            return;
        }

        // Left alone for a minute, it eases to a stop. The pointer or a key brings it back.
        const left = now - this.touched > IDLE_AFTER_MS;
        this.pace += ((left ? 0 : 1) - this.pace) * (1 - Math.exp(-Math.min(0.5, real) * 1.8));
        if (left && this.pace < 0.01) {
            this.stop();
            return;
        }

        this.watchSpeed(real);
        this.step(Math.min(0.05, real) * this.pace);
        this.paint();
    };

    private stop(): void {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
    }

    /** Draws fewer pixels if frames have been slow for a second and a half. */
    private watchSpeed(real: number): void {
        // A very long gap is a hidden tab or a busy page, not a slow graphics card.
        if (real > 0.25) return;
        this.slowFor = real > 0.026 ? this.slowFor + real : Math.max(0, this.slowFor - real * 2);
        if (this.slowFor > 1.5 && this.quality > 0.4) {
            this.quality *= 0.75;
            this.slowFor = 0;
            this.fitCanvas();
        }
    }

    private readonly onVisibilityChange = (): void => {
        if (this.dead || this.paused) return;
        if (document.hidden) {
            this.stop();
        } else {
            this.wake();
        }
    };

    private readonly onMotionChange = (): void => {
        this.want = [0, 0];
        this.near = false;
        this.drag = null;
        this.spin = [0, 0];
        this.wake();
    };

    private readonly onContextLost = (event: Event): void => {
        // Without this the browser never gives the context back.
        event.preventDefault();
        this.stop();
        this.graphics = null;
        this.ok = false;
        this.onAvailable?.(false);
    };

    private readonly onContextRestored = (): void => {
        if (this.dead || !this.connect(this.buildBall())) return;
        this.fade(0);
        for (let i = 0; i < 260; i++) this.step(1 / 40, true);
        this.onAvailable?.(true);
        if (!this.paused) {
            this.paint();
            this.wake();
        }
    };

    /* ---- Setting up ---- */

    /** Makes the panels and returns their triangles. */
    private buildBall(): number[] {
        const random = randomFrom(11);
        const data: number[] = [];
        this.panels = panelShapes().map((shape) => {
            const { first, n } = addPanelMesh(shape, data);
            // The design drew four more numbers here. Skipping them would change which panels open first.
            for (let k = 0; k < 4; k++) random();
            const colour = shape.five ? C.five : C.six;
            const panel: Panel = {
                c: shape.c,
                five: shape.five,
                first,
                n,
                ax: V.norm([random() - 0.5, random() - 0.5, random() - 0.5]),
                ph: (random(), random() * 6.28),
                order: random(),
                far: 0,
                lift: 0,
                push: [0, 0, 0],
                pv: [0, 0, 0],
                lit: 0,
                rest: colour,
                tint: colour,
                line: this.seam,
            };
            return panel;
        });
        this.byOrder = [...this.panels].sort((a, b) => a.order - b.order);
        const angle = (p: Panel) => Math.atan2(p.c[1], p.c[0]);
        this.track = [...this.panels].sort((a, b) => angle(a) - angle(b));
        this.motes = Array.from({ length: 46 }, () => [
            (random() - 0.5) * 8,
            random() * 3.4 - 1.35,
            (random() - 0.5) * 5,
            random() * 6.28,
        ]);

        // Each menu choice has its own panel, spread round the ball.
        const hexagons = this.panels.filter((p) => !p.five);
        this.faces = [hexagons[2]];
        const closest = (p: Panel) => Math.max(...this.faces.map((k) => V.dot(k.c, p.c)));
        while (this.faces.length < 4) {
            const rest = hexagons.filter((h) => !this.faces.includes(h));
            this.faces.push(rest.sort((a, b) => closest(a) - closest(b))[0]);
        }
        return data;
    }

    /** Sets up WebGL. Any failure leaves `ok` false instead of breaking the page. */
    private connect(data: number[]): boolean {
        let gl: WebGLRenderingContext | null = null;
        try {
            gl = this.canvas.getContext("webgl", { antialias: true, alpha: false });
            if (!gl) return false;
            const context = gl;

            const buffer = (values: number[]): WebGLBuffer => {
                const b = context.createBuffer();
                context.bindBuffer(context.ARRAY_BUFFER, b);
                context.bufferData(context.ARRAY_BUFFER, new Float32Array(values), context.DYNAMIC_DRAW);
                return b;
            };
            const life = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, life);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

            this.graphics = {
                gl,
                room: compile(gl, ROOM_VERTEX, ROOM_FRAGMENT),
                skin: compile(gl, SKIN_VERTEX, SKIN_FRAGMENT),
                dust: compile(gl, DUST_VERTEX, DUST_FRAGMENT),
                panels: buffer(data),
                quad: buffer([-1, -1, 3, -1, -1, 3]),
                motes: buffer(new Array<number>(this.motes.length * 3).fill(0)),
                life,
            };
            this.ok = true;
        } catch (error) {
            console.warn("The background could not start, so the page is showing without it.", error);
            gl?.getExtension("WEBGL_lose_context")?.loseContext();
            this.graphics = null;
            this.ok = false;
        }
        return this.ok;
    }

    /** Gives the canvas the right number of pixels. True if that changed. */
    private fitCanvas(): boolean {
        const scale = this.pixelRatio * this.quality;
        const width = Math.max(1, Math.round(this.goal.width * scale));
        const height = Math.max(1, Math.round(this.goal.height * scale));
        if (this.canvas.width === width && this.canvas.height === height) return false;
        this.canvas.width = width;
        this.canvas.height = height;
        return true;
    }

    /** Moves the ball and the dimmed areas towards where the page wants them. */
    private follow(dt: number): void {
        const { place, goal, speed } = this;
        // A spring that never overshoots, so the ball sets off as gently as it arrives.
        const fade = Math.exp(-dt * STIFFNESS);
        for (const k of ["x", "y", "r"] as const) {
            const from = place[k] - goal[k];
            const pull = (speed[k] + STIFFNESS * from) * dt;
            place[k] = goal[k] + (from + pull) * fade;
            speed[k] = (speed[k] - STIFFNESS * pull) * fade;
        }
        if (this.away() < 0.05) {
            Object.assign(place, { x: goal.x, y: goal.y, r: goal.r });
            this.speed = { x: 0, y: 0, r: 0 };
        }

        const amount = 1 - Math.exp(-dt * 3.6);
        const move = (from: number, to: number) => from + (to - from) * amount;
        place.words = place.words.map((w, i) => w.map((v, k) => move(v, goal.words[i][k])) as Words);
    }

    /** How far the ball still has to go, in pixels. */
    private away(): number {
        const { place, goal } = this;
        return Math.hypot(place.x - goal.x, place.y - goal.y, place.r - goal.r);
    }

    /** Half the page's width in wall units. */
    private halfWidth(): number {
        return (this.place.width / this.place.height) * HALF_HEIGHT;
    }

    /** The ball's centre in wall units, from the middle of the page. */
    private middle(): [number, number] {
        const { x, y, width, height } = this.place;
        return [((x / width) * 2 - 1) * this.halfWidth(), (1 - (y / height) * 2) * HALF_HEIGHT];
    }

    /* ---- Game of Life ---- */

    private colonyAnywhere(): void {
        this.colony(Math.floor(this.random() * COLS), Math.floor(this.random() * ROWS));
    }

    private colony(x: number, y: number): void {
        // Always in pairs, one on each side of the halfway line. The rules keep the two halves alike from then on.
        const shape = [0, 1, 2, 3, 4].map(() => [
            Math.floor(this.random() * 3),
            Math.floor(this.random() * 3),
        ]);
        for (const [a, b] of shape) {
            const o = ((((y + b) % ROWS) + ROWS) % ROWS) * COLS;
            const c = (((x + a) % COLS) + COLS) % COLS;
            this.cells[o + c] = 1;
            this.cells[o + ((COLS - c) % COLS)] = 1;
        }
    }

    /** Adds up a tile's six neighbours. */
    private around(from: Uint8Array | Float32Array, x: number, y: number): number {
        const up = ((y + ROWS - 1) % ROWS) * COLS;
        const down = ((y + 1) % ROWS) * COLS;
        const o = y * COLS;
        const l = (x + COLS - 1) % COLS;
        const r = (x + 1) % COLS;
        const a = x & 1 ? o : up;
        const b = x & 1 ? down : o;
        return from[up + x] + from[down + x] + from[a + l] + from[b + l] + from[a + r] + from[b + r];
    }

    private generation(): void {
        const now = this.cells;
        const next = this.nextCells;
        next.fill(0);
        let alive = 0;
        for (let y = 0; y < ROWS; y++) {
            for (let x = 0; x < COLS; x++) {
                const i = y * COLS + x;
                // Six neighbours: born on 2, lives on with 3 or 4.
                const n = this.around(now, x, y);
                const on = now[i] ? n === 3 || n === 4 : n === 2;
                if (!on) continue;
                next[i] = 1;
                alive++;
                this.age[i] = now[i] ? Math.min(255, this.age[i] + 1) : 0;
            }
        }
        this.cells = next;
        this.nextCells = now;
        // The rules run dry on their own, so new pairs keep starting.
        for (let k = 0; k < 3; k++) if (alive < 1150 && this.random() < 0.45) this.colonyAnywhere();
    }

    private spread(): void {
        // Light leaks from tile to tile, a little weaker each time, so it thins out instead of stopping.
        const prev = this.spill;
        const next = this.nextSpill;
        for (let y = 0; y < ROWS; y++) {
            for (let x = 0; x < COLS; x++) {
                const i = y * COLS + x;
                next[i] = (0.945 * this.around(prev, x, y)) / 6 + 0.055 * this.glow[i];
            }
        }
        this.spill = next;
        this.nextSpill = prev;
    }

    private fade(dt: number): void {
        this.leak = Math.min(0.2, this.leak + dt);
        while (this.leak >= 1 / 40) {
            this.leak -= 1 / 40;
            this.spread();
        }
        // Cells rise and fall slowly while the game runs quickly, so it drifts instead of blinking.
        const up = 1 - Math.exp(-dt * 5);
        const down = 1 - Math.exp(-dt * 1.2);
        for (let i = 0; i < this.glow.length; i++) {
            const goal = this.cells[i] ? 1 - Math.min(0.55, this.age[i] * 0.02) : 0;
            const g = this.glow[i] + (goal - this.glow[i]) * (goal > this.glow[i] ? up : down);
            this.glow[i] = g;
            this.pixels[i * 4] = g * 255;
            this.pixels[i * 4 + 1] = 255 * Math.exp(-this.age[i] * 0.07);
            this.pixels[i * 4 + 2] = Math.min(255, Math.sqrt(this.spill[i]) * 330);
            this.pixels[i * 4 + 3] = 255;
        }
        if (!this.graphics) return;
        const { gl, life } = this.graphics;
        gl.bindTexture(gl.TEXTURE_2D, life);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, COLS, ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
    }

    private liveWall(dt: number): void {
        // Moving the pointer starts new tiles under it.
        const at: [number, number] = [this.want[0] * this.halfWidth(), this.want[1] * HALF_HEIGHT];
        const moved = Math.hypot(at[0] - this.bornAt[0], at[1] - this.bornAt[1]);
        if (this.near && moved > 0.7 && this.t - this.bornT > 0.7) {
            this.bornT = this.t;
            this.bornAt = at;
            const home = this.middle();
            const col = Math.round((at[0] - home[0]) / 0.225);
            const row = Math.round((home[1] - at[1]) / 0.2598 - (col & 1 ? 0.5 : 0));
            this.colony(col + COLS / 2 - 1, row + ROWS / 2 - 1);
        }
        this.beat += dt * C.rate;
        if (this.beat >= 1) {
            this.beat -= 1;
            this.generation();
        }
        this.fade(dt);
    }

    /* ---- The ball ---- */

    /** What the ball should be doing for the screen that is showing. */
    private plan(): Plan {
        const { view, choice, match, team, teamSize, seats, typed, busy } = this.screen;
        const front = V.norm([0, 0.1, 1]);
        const near = (c: Vec3) => [...this.panels].sort((a, b) => V.dot(b.c, c) - V.dot(a.c, c));
        const up: Plan["up"] = new Map();
        const far: Plan["far"] = new Map();

        if (view === "loose") {
            // The ball sits a little open, every panel straight out from its place so none can touch.
            // Each letter typed closes some. While the page is working it is shut, and a light runs round it.
            const shut = busy ? this.panels.length : typed * 1.5;
            this.byOrder.forEach((p, i) => {
                if (i >= shut) far.set(p, 0.16 + 0.19 * p.order);
            });
            if (busy) {
                this.track.forEach((p, i) => {
                    const behind = (((i / this.track.length - this.t * 0.3) % 1) + 1) % 1;
                    if (behind > 0.8) up.set(p, [0.06, 0, 0.9]);
                });
            }
            return { q: null, up, far };
        }
        if (view === "closed") return { q: null, up, far };
        if (view === "home") {
            const p = this.faces[choice];
            up.set(p, [0.17, 0, 1]);
            return { q: Q.between(p.c, TOWARDS_ITEM[choice]), up, far };
        }
        if (view === "history") {
            const p = near(this.faces[2].c)[match % 32];
            up.set(p, [0.17, team, 1]);
            return { q: Q.between(p.c, TOWARDS_LIST), up, far };
        }
        if (view === "join") {
            const c = this.faces[1].c;
            for (const p of near(c).slice(0, Math.min(19, typed))) up.set(p, [0.1, 0, 1]);
            return { q: Q.between(c, front), up, far };
        }

        const c = this.faces[0].c;
        const q = Q.between(c, front);
        if (view === "lobby") {
            // Every seat is a panel: low and dark while it's open, raised when someone sits there,
            // highest and brightest when they're ready.
            const places = near(c)
                .slice(0, 22)
                .map((p) => ({ p, v: Q.rot(q, p.c) }))
                .filter((o) => !o.p.five);
            for (const team of [1, 2] as const) {
                const sign = team === 1 ? -1 : 1;
                const taken = seats.filter((seat) => seat.team === team);
                places
                    .filter((o) => o.v[0] * sign > 0.18)
                    .sort((a, b) => b.v[2] - a.v[2])
                    .slice(0, taken.length)
                    // In the same order as the names, from the top.
                    .sort((a, b) => b.v[1] - a.v[1])
                    .forEach((o, i) => {
                        const { state } = taken[i];
                        up.set(o.p, [[0.03, 0.1, 0.19][state], team, [0.16, 0.55, 1.15][state]]);
                    });
            }
            return { q, up, far };
        }
        if (view === "score") {
            // One panel for every goal, orange on the left and blue on the right, with the winner's
            // brighter. There is room for eight a side.
            const places = this.panels
                .map((p) => ({ p, v: Q.rot(q, p.c) }))
                .filter((o) => o.v[2] > 0.05 && o.p !== this.faces[0]);
            for (const team of [1, 2] as const) {
                const sign = team === 1 ? -1 : 1;
                const goals = seats.filter((seat) => seat.team === team);
                const bright = goals[0]?.state === 2;
                places
                    .filter((o) => o.v[0] * sign > 0.06)
                    .sort((a, b) => b.v[2] - a.v[2])
                    .slice(0, Math.min(8, goals.length))
                    .forEach((o) => up.set(o.p, bright ? [0.15, team, 1.1] : [0.08, team, 0.5]));
            }
            return { q, up, far };
        }

        // Creating a room: one lifted panel for each player, orange on the left and blue on the right.
        const seen = near(c)
            .slice(0, 19)
            .map((p) => ({ p, v: Q.rot(q, p.c) }))
            .filter((o) => !o.p.five);
        for (const sign of [-1, 1]) {
            seen.filter((o) => o.v[0] * sign > 0.18)
                .sort((a, b) => b.v[2] - a.v[2])
                .slice(0, teamSize)
                .forEach((o) => up.set(o.p, [0.15, sign < 0 ? 1 : 2, 1]));
        }
        return { q, up, far };
    }

    private step(dt: number, still = false): void {
        if (!still) this.t += dt;
        const t = this.t;
        const ease = (k: number) => 1 - Math.exp(-dt * k);
        const plan = this.plan();
        const view = this.screen.view;
        this.follow(dt);

        const near = ease(3.2);
        this.ptr = [
            this.ptr[0] + (this.want[0] - this.ptr[0]) * near,
            this.ptr[1] + (this.want[1] - this.ptr[1]) * near,
        ];
        this.mouse += ((this.near ? 1 : 0) - this.mouse) * ease(2.5);

        this.turn(dt, still, plan.q);
        const inverse: Quat = [-this.q[0], -this.q[1], -this.q[2], this.q[3]];

        // While teams are showing, the rest of the ball steps back so orange and blue are easy to tell apart.
        const shades = view === "lobby" || view === "score";
        const teams = shades || view === "create" || view === "history";
        const e = ease(3.4);
        for (const p of this.panels) {
            p.far += ((plan.far.get(p) ?? 0) - p.far) * ease(2.6);

            const up = plan.up.get(p);
            p.lift += ((up ? up[0] : 0) - p.lift) * e;
            p.lit += ((up ? Math.min(1, up[2]) : 0) - p.lit) * e;

            let tint = teams ? V.mix(p.rest, C.calm, C.back) : p.rest;
            let line = V.mul(this.seam, teams ? 0.26 : 1);
            if (up && up[1] !== 0) {
                tint = up[1] === 1 ? C.orange : C.blue;
                line = V.mul(tint, 1.5);
                if (shades) {
                    tint = V.mul(tint, up[2]);
                    line = V.mul(up[1] === 1 ? C.orangeLine : C.blueLine, 0.35 + up[2] * 0.6);
                }
            } else if (up) {
                tint = V.mul(this.seam, view === "loose" ? 0.5 : 0.66);
                line = V.mix(this.seam, [0.95, 0.98, 1], 0.62);
            }
            p.tint = V.mix(p.tint, tint, e);
            p.line = V.mix(p.line, line, e);

            this.makeWay(p, inverse, dt);
        }

        this.at[1] = Math.sin(t * 0.5) * 0.03;
        if (!still) this.liveWall(dt);
    }

    /** Turning: your drag first, then an unhurried return to the chosen panel. */
    private turn(dt: number, still: boolean, goal: Quat | null): void {
        const t = this.t;
        const free = performance.now() - this.dragged < 1400 && !still;
        const slow = Math.exp(-dt * (this.drag ? 9 : 1.5));
        this.spin = [this.spin[0] * slow, this.spin[1] * slow];
        if (Math.abs(this.spin[0]) + Math.abs(this.spin[1]) > 0.001) {
            const turned = Q.mul(Q.axis([0, 1, 0], this.spin[1] * dt), Q.axis([1, 0, 0], this.spin[0] * dt));
            this.q = Q.mul(turned, this.q);
        }
        if (!goal) {
            this.q = Q.mul(Q.axis(V.norm([0.12, 1, 0]), still ? 0 : dt * 0.11), this.q);
        } else if (!free) {
            const sway = Q.mul(
                Q.axis([0, 1, 0], Math.sin(t * 0.35) * 0.1),
                Q.axis([1, 0, 0], Math.sin(t * 0.27) * 0.05)
            );
            this.settle = Math.min(1, this.settle + dt * 0.7);
            const amount = 1 - Math.exp(-dt * (2.6 * this.settle + 0.15));
            this.q = Q.slerp(this.q, Q.mul(sway, goal), amount);
        }
    }

    /** Panels make way for the pointer, loose ones most. */
    private makeWay(p: Panel, inverse: Quat, dt: number): void {
        const { x, y, r, width, height } = this.place;
        const { at } = this.pose(p);
        const size = r / (1 - at[2] / EYE[2]);
        // Distances are in halves of the page's height.
        const dx = ((x + at[0] * size - ((this.ptr[0] + 1) / 2) * width) / height) * 2;
        const dy = (((1 - this.ptr[1]) / 2) * height - (y - at[1] * size)) / height * 2;
        const d = Math.hypot(dx, dy);
        const f = this.near && d < 0.4 ? (1 - d / 0.4) * (0.3 + p.far * 1.4) : 0;
        const force = Q.rot(inverse, [(dx / (d || 1)) * f, (dy / (d || 1)) * f, f * 0.3]);
        for (let k = 0; k < 3; k++) {
            p.pv[k] += (force[k] - p.push[k] * 3.2 - p.pv[k] * 2.8) * dt;
            p.push[k] += p.pv[k] * dt;
        }
    }

    /** Where a panel is and how it is turned. Loose panels also breathe and rock a little. */
    private pose(p: Panel): { at: Vec3; turn: Quat } {
        const out = 1 + p.lift + p.far * (1 + 0.12 * Math.sin(this.t * 0.7 + p.ph));
        const rock = p.far * 0.7 * Math.sin(this.t * 0.4 + p.ph);
        return {
            at: V.add(Q.rot(this.q, V.add(V.mul(p.c, out), p.push)), this.at),
            turn: Q.mul(this.q, Q.axis(p.ax, rock)),
        };
    }

    private paint(): void {
        const spot = this.place;
        this.onMove?.({ x: spot.x, y: spot.y, r: spot.r, settled: this.away() < 3 });
        if (!this.graphics) return;
        const { gl, room, skin, dust } = this.graphics;
        const { width, height } = this.canvas;
        const { width: pageWidth, height: pageHeight, x, y, r, words } = this.place;
        const halfWidth = this.halfWidth();

        // The camera follows the pointer a little, and always looks straight at the ball.
        // Then the picture is slid and sized to where the page wants it.
        const eye = V.add(EYE, [this.ptr[0] * 0.22, this.ptr[1] * 0.1, 0]);
        const far = EYE[2];
        const zn = 1;
        const zf = 30;
        const a = (zf + zn) / (zn - zf);
        const b = (2 * zf * zn) / (zn - zf);
        const X = (r * 2) / pageWidth;
        const Y = (r * 2) / pageHeight;
        const ox = X * eye[0] + (x / pageWidth) * 2 - 1;
        const oy = Y * eye[1] + 1 - (y / pageHeight) * 2;
        const view = [
            X * far, 0, 0, 0,
            0, Y * far, 0, 0,
            -ox, -oy, a, -1,
            (ox - X * eye[0]) * far, (oy - Y * eye[1]) * far, b - a * far, far,
        ];
        const attribute = (program: Program, name: string, size: number, stride: number, offset: number) => {
            const l = program.a(name);
            gl.enableVertexAttribArray(l);
            gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, offset);
            return l;
        };

        gl.viewport(0, 0, width, height);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);

        // The wall.
        gl.useProgram(room.p);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.graphics.quad);
        const corner = attribute(room, "q", 2, 0, 0);
        gl.uniform2fv(room.u.home, this.middle());
        gl.uniform1f(room.u.half_w, halfWidth);
        const units = (HALF_HEIGHT * 2) / pageHeight;
        gl.uniform4fv(room.u["words[0]"], words.flatMap(([left, top, w, h]) => [
            (left - pageWidth / 2) * units,
            (pageHeight / 2 - top) * units,
            w * units,
            h * units,
        ]));
        gl.uniform3f(room.u.mouse, this.ptr[0] * halfWidth, this.ptr[1] * HALF_HEIGHT, this.mouse);
        gl.uniform1f(room.u.t, this.t);
        gl.bindTexture(gl.TEXTURE_2D, this.graphics.life);
        gl.uniform1i(room.u.life, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disableVertexAttribArray(corner);

        // The ball.
        gl.useProgram(skin.p);
        gl.enable(gl.DEPTH_TEST);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.graphics.panels);
        const parts = [
            attribute(skin, "pos", 3, 28, 0),
            attribute(skin, "nor", 3, 28, 12),
            attribute(skin, "edge", 1, 28, 24),
        ];
        gl.uniform1f(skin.u.gloss, C.gloss);
        gl.uniformMatrix4fv(skin.u.vp, false, view);
        gl.uniform3fv(skin.u.eye, eye);
        gl.uniform2f(skin.u.res, width, height);
        gl.uniform3f(
            skin.u.lamp,
            (((this.ptr[0] + 1) / 2) * pageWidth - x) / r,
            (y - ((1 - this.ptr[1]) / 2) * pageHeight) / r,
            2.1
        );
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        for (const p of this.panels) {
            const { at, turn } = this.pose(p);
            gl.uniform4fv(skin.u.turn, turn);
            gl.uniform3fv(skin.u.c, p.c);
            gl.uniform3fv(skin.u.at, at);
            gl.uniform3fv(skin.u.tint, p.tint);
            gl.uniform1f(skin.u.lit, p.lit);
            gl.uniform3fv(skin.u.line, p.line);
            gl.drawArrays(gl.TRIANGLES, p.first, p.n);
        }
        for (const l of parts) gl.disableVertexAttribArray(l);

        // Dust, drifting round the ball.
        gl.useProgram(dust.p);
        gl.depthMask(false);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.graphics.motes);
        const moteData = this.moteData;
        for (let i = 0; i < this.motes.length; i++) {
            const [mx, my, z, h] = this.motes[i];
            const o = i * 3;
            moteData[o] = mx + Math.sin(this.t * 0.09 + h) * 0.5;
            moteData[o + 1] = my + Math.sin(this.t * 0.13 + h * 2) * 0.22;
            moteData[o + 2] = z;
        }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, moteData);
        const mote = attribute(dust, "pos", 3, 0, 0);
        gl.uniformMatrix4fv(dust.u.vp, false, view);
        gl.uniform1f(dust.u.size, (18.2 * height) / 1440);
        gl.drawArrays(gl.POINTS, 0, this.motes.length);
        gl.disableVertexAttribArray(mote);
        gl.depthMask(true);
    }
}
