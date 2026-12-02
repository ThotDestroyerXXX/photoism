// Lights the cork with one point light, using the texture's brightness as its relief.
// Draws only when asked, so it costs nothing while the light is still.

const TILE = 480 // CSS px, matches the background-size fallback in style.css

const VERTEX = `#version 300 es
void main() {
  // One triangle that covers the canvas.
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uCork;
uniform vec2 uSize;
uniform vec2 uLight;
uniform float uScale;
out vec4 colour;

float height(vec2 uv) {
  return dot(texture(uCork, uv).rgb, vec3(0.299, 0.587, 0.114));
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uScale - gl_FragCoord.y) / uScale;
  vec2 uv = p / ${TILE}.0;
  vec2 e = vec2(1.5 / 960.0, 0.0);
  vec3 normal = normalize(vec3(
    (height(uv - e.xy) - height(uv + e.xy)) * 3.0,
    (height(uv - e.yx) - height(uv + e.yx)) * 3.0,
    1.0));
  vec3 toLight = vec3(uLight - p, 0.4 * max(uSize.x, uSize.y));
  float diffuse = max(dot(normal, normalize(toLight)), 0.0);
  float reach = 1.0 - smoothstep(0.0, 1.0, length(uLight - p) / length(uSize));
  colour = vec4(texture(uCork, uv).rgb * (0.4 + 0.5 * diffuse + 0.3 * reach), 1.0);
}`

export interface Cork {
  /** Light position, each axis from -1 (left or top) to 1 (right or bottom). */
  draw: (x: number, y: number) => void
  destroy: () => void
}

/** Returns null when WebGL 2 is unavailable; the CSS cork stays visible. */
export function createCork(canvas: HTMLCanvasElement): Cork | null {
  const gl = canvas.getContext('webgl2', { antialias: false, powerPreference: 'low-power' })
  if (!gl) return null

  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('Cork shader failed:', gl.getProgramInfoLog(program))
    gl.deleteProgram(program)
    return null
  }
  gl.useProgram(program)
  const uSize = gl.getUniformLocation(program, 'uSize')
  const uLight = gl.getUniformLocation(program, 'uLight')
  const uScale = gl.getUniformLocation(program, 'uScale')

  const texture = gl.createTexture()
  const image = new Image()
  const light = { x: 0, y: 0 }
  let ready = false

  const render = () => {
    if (!ready || gl.isContextLost()) return
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    const scale = Math.min(devicePixelRatio, 1.5)
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(height * scale)
      gl.viewport(0, 0, canvas.width, canvas.height)
    }
    gl.uniform2f(uSize, width, height)
    gl.uniform2f(uLight, ((light.x + 1) / 2) * width, ((light.y + 1) / 2) * height)
    gl.uniform1f(uScale, canvas.height / height)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    canvas.classList.add('is-lit')
  }

  image.onload = () => {
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    ready = true
    render()
  }
  image.src = '/board/cork.jpg'

  const observer = new ResizeObserver(render)
  observer.observe(canvas)

  const lost = () => canvas.classList.remove('is-lit')
  canvas.addEventListener('webglcontextlost', lost)

  return {
    draw: (x, y) => {
      light.x = x
      light.y = y
      render()
    },
    destroy: () => {
      image.onload = null
      ready = false
      observer.disconnect()
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.classList.remove('is-lit')
      gl.deleteTexture(texture)
      gl.deleteProgram(program)
    },
  }
}
