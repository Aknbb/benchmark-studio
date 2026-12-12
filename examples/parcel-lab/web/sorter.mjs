import * as THREE from './vendor/three.module.js';

const width = 960;
const height = 600;
const canvas = document.querySelector('#sorter');
const status = document.querySelector('#scene-status');
const preset = document.querySelector('#preset');
const pause = document.querySelector('#pause');
const query = new URLSearchParams(location.search);
const turkish = query.get('lang') === 'tr';
const mode = query.get('mode');
const managed = mode === 'bench' || mode === 'open';
const local = (en, tr) => turkish ? tr : en;
const profiles = {
  light: { shadowSize: 512, shadowLights: 1, fillLights: 2, scale: 1 },
  standard: { shadowSize: 1536, shadowLights: 3, fillLights: 6, scale: 2.5 },
  heavy: { shadowSize: 2048, shadowLights: 4, fillLights: 8, scale: 3 },
};
const inspectionProfile = { shadowSize: 2048, shadowLights: 5, fillLights: 10, scale: 4.5, resolveRadius: 2, hemisphere: 1.1 };
const cartonColors = [0xf5b46b, 0xe3a269, 0xeac39d, 0x82cbc2, 0x6ca8ba, 0xe5ddbe];
const pitch = 2.25;
const markerNames = ['fragile', 'dry', 'cold', 'upright', 'express', 'return'];

document.documentElement.lang = turkish ? 'tr' : 'en';
if (managed) {
  // The Chromium window is DPI-aware. Keep the measured output size in physical pixels.
  document.body.classList.add('studio');
  document.body.style.setProperty('--scene-css-width', `${width / devicePixelRatio}px`);
}
document.querySelector('#mode').textContent = mode === 'bench'
  ? local('Studio benchmark', 'Studio ölçümü')
  : local('Interactive preview', 'Etkileşimli önizleme');
if (turkish) {
  document.querySelector('h1').textContent = 'Paket Ayrıştırma';
  document.querySelector('#description').textContent = 'Paketlerin 3B konveyör hattında ilerleyişini izleyin.';
  document.querySelector('label[for="preset"]').textContent = 'Senaryo';
  canvas.setAttribute('aria-label', 'Üç boyutlu paket konveyörleri');
  const choices = ['Hafif ayrıştırma', 'Paket taşıma · billboardlar', 'Ayrıştırma karşılaştırması', 'Yüksek yoğunluk', 'Denetim taraması'];
  Array.from(preset.options).forEach((option, index) => { option.textContent = choices[index]; });
}
pause.textContent = local('Pause', 'Duraklat');

let renderer;
let active;
let origin = performance.now();
let pausedAt = null;
let revision = 0;

function showError(error) {
  status.hidden = false;
  status.dataset.error = '';
  status.textContent = error.message;
}

function validatedScene(data) {
  if (!data || data.schemaVersion !== 1 || typeof data.name !== 'string' || data.name.length === 0 ||
      !Number.isInteger(data.parcelCount) || data.parcelCount < 1 || data.parcelCount > 8192 ||
      !Number.isInteger(data.lanes) || data.lanes < 1 || data.lanes > 32 || data.lanes > data.parcelCount ||
      !Number.isInteger(data.seed) || data.seed < 0 || data.seed > 2147483647 ||
      !Number.isFinite(data.speed) || data.speed <= 0 || data.speed > 2 ||
      !Object.hasOwn(profiles, data.detail) || !['sorting', 'inspection', 'handling'].includes(data.view)) {
    throw new Error(local('The Parcel Sorter scene settings are invalid.', 'Paket ayrıştırma sahnesinin ayarları geçersiz.'));
  }
  return data;
}

function surface(color, metalness = 0, roughness = 0.68) {
  return new THREE.MeshStandardMaterial({ color, metalness, roughness });
}

function box(parent, material, x, y, z, w, h, d) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function labelTexture() {
  const label = document.createElement('canvas');
  label.width = label.height = 128;
  const context = label.getContext('2d');
  context.fillStyle = '#f0dfc0';
  context.fillRect(0, 0, 128, 128);
  context.fillStyle = '#ddc5a3';
  context.fillRect(55, 0, 15, 128);
  context.fillStyle = '#fff9ed';
  context.fillRect(77, 17, 35, 56);
  context.fillStyle = '#323b38';
  for (let x = 81; x < 109; x += 4) context.fillRect(x, 24, x % 3 === 0 ? 3 : 2, 29);
  context.fillRect(81, 60, 17, 3);
  const texture = new THREE.CanvasTexture(label);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function buildConveyor(scene, lanes, length) {
  const floor = surface(0x283d46, 0.12);
  const rail = surface(0x72949a, 0.32, 0.42);
  const belt = surface(0x17282f, 0.18);
  const panel = surface(0x3c686b, 0.26);
  const paint = surface(0xc69148);
  const depotWidth = lanes * pitch;
  box(scene, floor, 0, -0.28, 0, length + 9, 0.5, depotWidth + 7);
  for (const sign of [-1, 1]) {
    box(scene, paint, 0, -0.01, sign * (depotWidth / 2 + 2.3), length + 5, 0.035, 0.05);
    box(scene, paint, sign * (length / 2 + 2.5), -0.01, 0, 0.05, 0.035, depotWidth + 4.6);
  }
  for (let lane = 0; lane < lanes; lane++) {
    const z = (lane - (lanes - 1) / 2) * pitch;
    box(scene, panel, 0, 0.25, z, length + 0.24, 0.42, 1.52);
    box(scene, belt, 0, 0.51, z, length, 0.12, 1.28);
    for (const side of [-1, 1]) {
      box(scene, rail, 0, 0.57, z + side * 0.73, length + 0.26, 0.14, 0.12);
      box(scene, paint, side * (length / 2 + 0.32), 0.56, z, 0.47, 0.12, 1.3);
      box(scene, panel, side * (length / 2 + 1.14), 0.27, z, 1.13, 0.46, 1.52);
    }
  }
}

function illuminate(scene, length, depotWidth, profile) {
  scene.add(new THREE.HemisphereLight(0xe2faff, 0x8e8c7c, profile.hemisphere ?? 1.65));
  const span = Math.max(length, depotWidth);
  for (let index = 0; index < profile.shadowLights; index++) {
    const intensity = index === 0 ? 2.2 : 1.6 / (profile.shadowLights - 1);
    const light = new THREE.DirectionalLight(index === 0 ? 0xffe0ad : 0xb4efff, intensity);
    const step = index * 2 * Math.PI / profile.shadowLights + 0.9;
    light.position.set(span * 0.32 * Math.cos(step), span * 0.65, span * 0.32 * Math.sin(step));
    light.castShadow = true;
    light.shadow.mapSize.set(profile.shadowSize, profile.shadowSize);
    const camera = light.shadow.camera;
    const padding = span * 0.68;
    Object.assign(camera, { left: -padding, right: padding, bottom: -padding, top: padding, near: 0.5, far: span * 1.6 });
    camera.updateProjectionMatrix();
    light.shadow.normalBias = 0.035;
    scene.add(light);
  }
  for (let index = 0; index < profile.fillLights; index++) {
    const light = new THREE.PointLight(index % 2 ? 0x86daf6 : 0xf8d398, 180 * Math.sqrt(2 / profile.fillLights), 32);
    light.position.set((index / Math.max(1, profile.fillLights - 1) - 0.5) * length, 5, (index % 2 ? -1 : 1) * depotWidth * 0.23);
    scene.add(light);
  }
}

function fitCamera(length, depotWidth, handling) {
  const span = Math.max(length, depotWidth);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, span * 6);
  if (handling) camera.position.set(span * 0.19, span, span * 0.78);
  else camera.position.set(span * 0.53, span * 0.86, span * 0.75);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  let maxX = 0;
  let maxY = 0;
  for (const x of [-(length / 2 + 4.5), length / 2 + 4.5]) {
    for (const z of [-(depotWidth / 2 + 3.5), depotWidth / 2 + 3.5]) {
      const view = new THREE.Vector3(x, 1, z).applyMatrix4(camera.matrixWorldInverse);
      maxX = Math.max(maxX, Math.abs(view.x));
      maxY = Math.max(maxY, Math.abs(view.y));
    }
  }
  const halfHeight = Math.max(maxY, maxX * height / width) * 1.07;
  Object.assign(camera, { left: -halfHeight * width / height, right: halfHeight * width / height, bottom: -halfHeight, top: halfHeight });
  camera.updateProjectionMatrix();
  return camera;
}

function buildScanner(scene, depotWidth) {
  const steel = surface(0x6b9394, 0.4, 0.45);
  const gate = new THREE.Group();
  const gateWidth = depotWidth + 1.3;
  const glass = new THREE.MeshBasicMaterial({ color: 0x45eacf, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
  const emit = new THREE.MeshBasicMaterial({ color: 0x70f8db });
  box(gate, steel, 0, 2.64, 0, 0.39, 0.21, gateWidth);
  box(gate, emit, 0, 2.5, 0, 0.28, 0.055, gateWidth - 0.3);
  for (const side of [-1, 1]) box(gate, steel, 0, 1.35, side * (gateWidth / 2), 0.38, 2.7, 0.32);
  const beam = new THREE.Mesh(new THREE.PlaneGeometry(gateWidth - 0.3, 2), glass);
  beam.rotation.y = Math.PI / 2;
  beam.position.y = 1.47;
  gate.add(beam);
  const inspectionLight = new THREE.SpotLight(0x76f9da, 220, 26, 1.1, 0.8);
  inspectionLight.position.set(0, 5, 0);
  gate.add(inspectionLight, inspectionLight.target);
  scene.add(gate);
  return gate;
}

function resolveMaterial(image, radius) {
  const samples = radius * 2 + 1;
  return new THREE.ShaderMaterial({
    uniforms: {
      source: { value: image.texture },
      stepSize: { value: new THREE.Vector2(1 / (samples * width), 1 / (samples * height)) },
    },
    vertexShader: `
      varying vec2 imageUv;
      void main() {
        imageUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D source;
      uniform vec2 stepSize;
      varying vec2 imageUv;
      void main() {
        vec4 color = vec4(0.0);
        for (int row = -${radius}; row <= ${radius}; row++) {
          for (int column = -${radius}; column <= ${radius}; column++) {
            color += texture2D(source, imageUv + vec2(float(column), float(row)) * stepSize);
          }
        }
        gl_FragColor = color / ${samples * samples}.0;
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

async function loadMarkers() {
  const loader = new THREE.ImageLoader();
  try {
    return await Promise.all(markerNames.map(name =>
      loader.loadAsync(new URL(`../markers/${name}.png`, import.meta.url).href)));
  } catch {
    throw new Error(local('Could not load the parcel icons.', 'Paket simgeleri yüklenemedi.'));
  }
}

function addMarkers(scene, camera, settings, images, parcels) {
  const materials = images.map(image => {
    const map = new THREE.Texture(image);
    map.colorSpace = THREE.SRGBColorSpace;
    map.needsUpdate = true;
    return new THREE.SpriteMaterial({ map, toneMapped: false, depthWrite: false, depthTest: false });
  });
  const size = 42 * (camera.top - camera.bottom) / height;
  // Both demos mark every sixth parcel in each lane, starting with its first.
  for (let first = 0, group = 0; first < settings.parcelCount; first += settings.lanes * 6, group++) {
    for (let lane = 0; lane < settings.lanes && first + lane < settings.parcelCount; lane++) {
      const sprite = new THREE.Sprite(materials[(lane + group) % materials.length]);
      sprite.center.set(0.5, 0);
      sprite.scale.set(size, size, 1);
      scene.add(sprite);
      parcels[first + lane].marker = sprite;
    }
  }
}

function buildScene(settings, images) {
  const scene = new THREE.Scene();
  const inspect = settings.view === 'inspection';
  scene.background = new THREE.Color(inspect ? 0x0d171c : 0x15242a);
  const perLane = Math.ceil(settings.parcelCount / settings.lanes);
  const length = Math.max(26, perLane * 0.34);
  const depotWidth = settings.lanes * pitch;
  const profile = inspect && settings.detail !== 'light' ? inspectionProfile : profiles[settings.detail];
  buildConveyor(scene, settings.lanes, length);
  illuminate(scene, length, depotWidth, profile);
  const camera = fitCamera(length, depotWidth, !!images);
  const scanner = inspect ? buildScanner(scene, depotWidth) : null;

  const cardboard = surface(0xd3b18c);
  const top = surface(0xe1c9a4);
  top.map = labelTexture();
  const material = [cardboard, cardboard, top, cardboard, cardboard, cardboard];
  const parcels = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, settings.parcelCount);
  parcels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  parcels.frustumCulled = false;
  parcels.castShadow = true;
  parcels.receiveShadow = true;
  scene.add(parcels);

  const parcelLayout = Array.from({ length: settings.parcelCount }, (_, index) => {
    const lane = index % settings.lanes;
    const phase = (Math.floor(index / settings.lanes) / perLane + ((lane * 17 + settings.seed) % 101) / 101) % 1;
    const variant = ((index * 13 + settings.seed) % 11) / 10;
    const tint = cartonColors[(index * 5 + settings.seed) % cartonColors.length];
    parcels.setColorAt(index, new THREE.Color(tint));
    return {
      phase,
      z: (lane - (settings.lanes - 1) / 2) * pitch,
      size: Math.min(1.15, length / perLane * 0.84) * (0.66 + variant * 0.34),
      height: 0.25 + variant * 0.39,
      depth: 0.54 + variant * 0.46,
    };
  });
  if (images) addMarkers(scene, camera, settings, images, parcelLayout);

  // Supersampling resolves moving package edges and labels before the fixed-size output.
  const image = profile.scale > 1 ? new THREE.WebGLRenderTarget(width * profile.scale, height * profile.scale) : null;
  const screen = image ? new THREE.Scene() : null;
  const screenCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  screenCamera.position.z = 1;
  if (image) screen.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), resolveMaterial(image, profile.resolveRadius ?? 1)));
  const transform = new THREE.Object3D();
  return {
    render(seconds) {
      const step = seconds * settings.speed;
      parcelLayout.forEach((parcel, index) => {
        transform.position.set(((parcel.phase + step) % 1 - 0.5) * length, 0.57 + parcel.height * 0.5, parcel.z);
        transform.scale.set(parcel.size, parcel.height, parcel.depth);
        transform.updateMatrix();
        parcels.setMatrixAt(index, transform.matrix);
        if (parcel.marker) parcel.marker.position.set(transform.position.x, 0.57 + parcel.height, parcel.z);
      });
      parcels.instanceMatrix.needsUpdate = true;
      if (scanner) scanner.position.x = Math.sin(seconds * 0.67) * length * 0.38;
      renderer.setRenderTarget(image);
      renderer.render(scene, camera);
      if (screen) {
        renderer.setRenderTarget(null);
        renderer.render(screen, screenCamera);
      }
    },
    dispose() {
      const assets = new Set();
      for (const graph of [scene, screen]) {
        graph?.traverse(object => {
          if (object.geometry) assets.add(object.geometry);
          for (const mat of [].concat(object.material || [])) {
            assets.add(mat);
            if (mat.map && mat.map !== image?.texture) assets.add(mat.map);
          }
          if (object.shadow) object.shadow.dispose();
        });
      }
      assets.forEach(asset => asset.dispose());
      image?.dispose();
    },
  };
}

function sceneUrl(name) {
  if (!managed) return new URL(`../scenes/${name}`, import.meta.url);
  const path = query.get('scenarioFile');
  if (!path || !/^\/examples\/parcel-lab\/scenes\/[a-z][a-z0-9-]*\.json$/.test(path)) {
    throw new Error(local('Studio did not supply a Parcel Sorter scene.', 'Studio bir paket ayrıştırma sahnesi göndermedi.'));
  }
  return new URL(path, location.origin);
}

async function loadScene(name) {
  const currentRevision = ++revision;
  const response = await fetch(sceneUrl(name));
  if (!response.ok) throw new Error(local('Could not load the scene settings.', 'Sahne ayarları yüklenemedi.'));
  const settings = validatedScene(await response.json());
  const images = settings.view === 'handling' ? await loadMarkers() : null;
  if (currentRevision !== revision) return;
  const next = buildScene(settings, images);
  next.render(0);
  active?.dispose();
  active = next;
  origin = performance.now();
  if (pausedAt !== null) pausedAt = origin;
  document.querySelector('#scene-name').textContent = images ? local(settings.name, 'Paket taşıma · billboardlar') : settings.name;
  const number = new Intl.NumberFormat(turkish ? 'tr-TR' : 'en-US');
  const parcelCount = number.format(settings.parcelCount);
  document.querySelector('#scene-facts').textContent = local(
    `${parcelCount} parcels · ${settings.lanes} conveyor lanes · ${width} × ${height}`,
    `${parcelCount} paket · ${settings.lanes} konveyör hattı · ${width} × ${height}`
  );
  delete status.dataset.error;
  status.hidden = true;
}

async function main() {
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  } catch {
    throw new Error(local('WebGL 2 is unavailable. Use a browser with hardware acceleration enabled.', 'WebGL 2 kullanılamıyor. Donanım hızlandırması açık bir tarayıcı kullanın.'));
  }
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  await loadScene(preset.value);
  renderer.setAnimationLoop(time => {
    if (pausedAt === null) active.render(Math.max(0, (time - origin) / 1000));
  });
  if (mode === 'bench') {
    const start = await fetch(`/start?width=${canvas.width}&height=${canvas.height}`, { cache: 'no-store' });
    if (!start.ok) throw new Error(local('Studio could not start the measurement.', 'Studio ölçümü başlatamadı.'));
    await start.text();
    origin = performance.now();
  }
  if (!managed) document.querySelector('#controls').hidden = false;
}

preset.addEventListener('change', () => { void loadScene(preset.value).catch(showError); });
pause.addEventListener('click', () => {
  if (pausedAt === null) {
    pausedAt = performance.now();
  } else {
    origin += performance.now() - pausedAt;
    pausedAt = null;
  }
  pause.setAttribute('aria-pressed', String(pausedAt !== null));
  pause.textContent = pausedAt === null ? local('Pause', 'Duraklat') : local('Resume', 'Devam et');
});

main().catch(showError);
