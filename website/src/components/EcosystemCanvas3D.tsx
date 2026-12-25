import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

interface EcosystemCanvas3DProps {
  /** Normalized hero scroll progress [0..1] for scroll-driven 3D camera choreography */
  scrollProgressRef: React.MutableRefObject<number>;
  className?: string;
}

/**
 * Interactive Three.js 3D MAGIDA Intelligent Commerce Ecosystem.
 *
 * Architectural dark-obsidian octahedron core illuminated from within by a
 * MAGIDA Red (#D91E2A) & Sun Orange (#FF7A1A) plasma heart, surrounded by
 * three precision gyroscopic rings and six interconnected commerce satellites
 * (POS, Stock, Vision, Purchasing, Dues, Multi-Store) streaming luminous data
 * packets into the intelligence core.
 *
 * Performance & accessibility safeguards:
 *  - Pixel ratio capped at 2
 *  - Automatically pauses RAF when scrolled out of view via IntersectionObserver
 *  - Respects prefers-reduced-motion (renders one crisp high-craft static frame)
 *  - Full WebGL geometry/material/renderer disposal on unmount
 */
export function EcosystemCanvas3D({ scrollProgressRef, className = '' }: EcosystemCanvas3DProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglFailed(true);
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(container.clientWidth || 640, container.clientHeight || 640);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(
      40,
      (container.clientWidth || 1) / (container.clientHeight || 1),
      0.1,
      100
    );
    camera.position.set(0, 0.35, 8.2);

    // Studio three-point lighting in MAGIDA Red & Sun Orange
    const ambient = new THREE.AmbientLight(0x2a1d17, 1.4);
    scene.add(ambient);

    const sunLight = new THREE.PointLight(0xff7a1a, 24, 24, 1.6);
    sunLight.position.set(4.5, 3.8, 5.2);
    scene.add(sunLight);

    const redRimLight = new THREE.PointLight(0xd91e2a, 22, 22, 1.6);
    redRimLight.position.set(-4.8, -2.5, 3.6);
    scene.add(redRimLight);

    const warmTopLight = new THREE.DirectionalLight(0xffe1c2, 1.35);
    warmTopLight.position.set(1.5, 6, 4);
    scene.add(warmTopLight);

    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    // 1. Central Faceted Smoked-Obsidian Intelligence Prism (translucent glass revealing glowing core)
    const outerPrismGeo = new THREE.OctahedronGeometry(1.42, 0);
    const outerPrismMat = new THREE.MeshPhysicalMaterial({
      color: 0x1e1512,
      metalness: 0.2,
      roughness: 0.12,
      transparent: true,
      opacity: 0.72,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      emissive: 0x4a0c0e,
      emissiveIntensity: 0.65,
    });
    const outerPrism = new THREE.Mesh(outerPrismGeo, outerPrismMat);
    rootGroup.add(outerPrism);

    // Precision architectural edge wireframe around the prism
    const prismEdgesGeo = new THREE.EdgesGeometry(outerPrismGeo);
    const prismEdgesMat = new THREE.LineBasicMaterial({
      color: 0xffa652,
      transparent: true,
      opacity: 0.65,
    });
    const prismEdges = new THREE.LineSegments(prismEdgesGeo, prismEdgesMat);
    outerPrism.add(prismEdges);

    // Inner glowing MAGIDA Red -> Sun Orange Intelligence Core
    const innerCoreGeo = new THREE.IcosahedronGeometry(0.72, 1);
    const innerCoreMat = new THREE.MeshStandardMaterial({
      color: 0xff8a24,
      emissive: 0xf23b1d,
      emissiveIntensity: 3.1,
      roughness: 0.2,
      metalness: 0.15,
    });
    const innerCore = new THREE.Mesh(innerCoreGeo, innerCoreMat);
    rootGroup.add(innerCore);

    // 2. Three Precision Brushed-Anodized Orbital Rings
    const ringMatDark = new THREE.MeshStandardMaterial({
      color: 0x26211e,
      metalness: 0.88,
      roughness: 0.24,
      emissive: 0x180906,
      emissiveIntensity: 0.3,
    });
    const ringMatEmber = new THREE.MeshStandardMaterial({
      color: 0xff7a1a,
      emissive: 0xd91e2a,
      emissiveIntensity: 1.25,
      metalness: 0.55,
      roughness: 0.2,
    });

    const ring1Geo = new THREE.TorusGeometry(2.25, 0.032, 18, 128);
    const ring1 = new THREE.Mesh(ring1Geo, ringMatDark);
    ring1.rotation.set(Math.PI * 0.36, Math.PI * 0.12, 0);
    rootGroup.add(ring1);

    const ring2Geo = new THREE.TorusGeometry(2.68, 0.018, 16, 128);
    const ring2 = new THREE.Mesh(ring2Geo, ringMatEmber);
    ring2.rotation.set(Math.PI * 0.62, -Math.PI * 0.22, 0.4);
    rootGroup.add(ring2);

    const ring3Geo = new THREE.TorusGeometry(3.15, 0.024, 16, 140);
    const ring3 = new THREE.Mesh(ring3Geo, ringMatDark);
    ring3.rotation.set(Math.PI * 0.48, Math.PI * 0.28, -0.35);
    rootGroup.add(ring3);

    // 3. Six Operational Commerce Satellites + Data Stream Filaments + Streaming Packets
    const satelliteDefs = [
      { radius: 2.68, angle: 0.2, tiltY: 0.9, color: 0xff7a1a },
      { radius: 3.15, angle: 1.25, tiltY: -0.75, color: 0xd91e2a },
      { radius: 2.45, angle: 2.35, tiltY: 1.15, color: 0xff9e3d },
      { radius: 3.05, angle: 3.35, tiltY: -1.05, color: 0xf0323e },
      { radius: 2.6, angle: 4.4, tiltY: 0.65, color: 0xff7a1a },
      { radius: 3.2, angle: 5.45, tiltY: -0.55, color: 0xffb35c },
    ];

    const satNodeGeo = new THREE.OctahedronGeometry(0.16, 0);
    const packetGeo = new THREE.SphereGeometry(0.055, 10, 10);
    const disposables: Array<{ dispose: () => void }> = [
      outerPrismGeo,
      outerPrismMat,
      prismEdgesGeo,
      prismEdgesMat,
      innerCoreGeo,
      innerCoreMat,
      ringMatDark,
      ringMatEmber,
      ring1Geo,
      ring2Geo,
      ring3Geo,
      satNodeGeo,
      packetGeo,
    ];

    const satellites: Array<{
      mesh: THREE.Mesh;
      packet: THREE.Mesh;
      line: THREE.Line;
      linePos: Float32Array;
      baseAngle: number;
      radius: number;
      tiltY: number;
      speed: number;
      packetPhase: number;
    }> = [];

    satelliteDefs.forEach((def, idx) => {
      const mat = new THREE.MeshStandardMaterial({
        color: def.color,
        emissive: def.color,
        emissiveIntensity: 1.5,
        metalness: 0.4,
        roughness: 0.2,
      });
      const mesh = new THREE.Mesh(satNodeGeo, mat);
      rootGroup.add(mesh);

      const packetMat = new THREE.MeshBasicMaterial({ color: 0xffd28a });
      const packet = new THREE.Mesh(packetGeo, packetMat);
      rootGroup.add(packet);

      const linePos = new Float32Array(6);
      const lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute('position', new THREE.BufferAttribute(linePos, 3));
      const lineMat = new THREE.LineBasicMaterial({
        color: def.color,
        transparent: true,
        opacity: 0.28,
      });
      const line = new THREE.Line(lineGeo, lineMat);
      rootGroup.add(line);

      disposables.push(mat, packetMat, lineGeo, lineMat);
      satellites.push({
        mesh,
        packet,
        line,
        linePos,
        baseAngle: def.angle,
        radius: def.radius,
        tiltY: def.tiltY,
        speed: 0.14 + (idx % 3) * 0.045,
        packetPhase: idx / satelliteDefs.length,
      });
    });

    // Subtle precision architectural grid dust (minimal, structured ring constellation)
    const dustCount = 90;
    const dustPositions = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      const a = (i / dustCount) * Math.PI * 2;
      const r = 3.55 + ((i * 7) % 10) * 0.09;
      dustPositions[i * 3] = Math.cos(a) * r;
      dustPositions[i * 3 + 1] = Math.sin(a * 2) * 0.55;
      dustPositions[i * 3 + 2] = Math.sin(a) * r;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
    const dustMat = new THREE.PointsMaterial({
      color: 0xff9e3d,
      size: 0.032,
      transparent: true,
      opacity: 0.42,
    });
    const dustRing = new THREE.Points(dustGeo, dustMat);
    dustRing.rotation.x = 0.55;
    rootGroup.add(dustRing);
    disposables.push(dustGeo, dustMat);

    // Pointer interactivity
    const targetPointer = { x: 0, y: 0 };
    const smoothPointer = { x: 0, y: 0 };
    const onPointerMove = (e: PointerEvent) => {
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = (e.clientY / window.innerHeight) * 2 - 1;
      targetPointer.x = nx;
      targetPointer.y = ny;
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });

    // Responsive resize
    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || 1;
      const h = container.clientHeight || 1;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const resizeObs = new ResizeObserver(onResize);
    resizeObs.observe(container);

    // Pause animation when off-screen
    let isVisible = true;
    const visObs = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.02 }
    );
    visObs.observe(container);

    const clock = new THREE.Clock();
    let rafId = 0;

    const renderFrame = (elapsed: number) => {
      const sp = scrollProgressRef.current || 0;
      smoothPointer.x += (targetPointer.x - smoothPointer.x) * 0.045;
      smoothPointer.y += (targetPointer.y - smoothPointer.y) * 0.045;

      // Scroll-linked perspective & scale transformation
      rootGroup.rotation.y = elapsed * 0.16 + smoothPointer.x * 0.42 + sp * 1.45;
      rootGroup.rotation.x = 0.18 + smoothPointer.y * 0.24 + sp * 0.35;
      const scale = Math.max(0.74, 1 - sp * 0.18);
      rootGroup.scale.setScalar(scale);

      outerPrism.rotation.y = elapsed * 0.28;
      outerPrism.rotation.z = Math.sin(elapsed * 0.4) * 0.14;

      innerCore.rotation.y = -elapsed * 0.45;
      innerCore.rotation.x = elapsed * 0.3;
      const pulse = 1 + Math.sin(elapsed * 2.2) * 0.06;
      innerCore.scale.setScalar(pulse);

      ring1.rotation.z = elapsed * 0.18;
      ring2.rotation.z = -elapsed * 0.24;
      ring3.rotation.y = elapsed * 0.11;
      dustRing.rotation.y = -elapsed * 0.06;

      satellites.forEach((sat) => {
        const theta = sat.baseAngle + elapsed * sat.speed;
        const x = Math.cos(theta) * sat.radius;
        const z = Math.sin(theta) * sat.radius;
        const y = Math.sin(theta * 1.5) * sat.tiltY;
        sat.mesh.position.set(x, y, z);
        sat.mesh.rotation.y = elapsed * 1.2;

        // Data packet flowing from operational satellite into the intelligence core
        const t = (elapsed * 0.42 + sat.packetPhase) % 1;
        const inv = 1 - t;
        sat.packet.position.set(x * inv, y * inv, z * inv);

        sat.linePos[0] = 0;
        sat.linePos[1] = 0;
        sat.linePos[2] = 0;
        sat.linePos[3] = x;
        sat.linePos[4] = y;
        sat.linePos[5] = z;
        (sat.line.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      });

      camera.position.z = 8.2 - sp * 1.2;
      renderer.render(scene, camera);
    };

    if (prefersReduced) {
      renderFrame(1.4);
    } else {
      const tick = () => {
        rafId = requestAnimationFrame(tick);
        if (!isVisible) return;
        renderFrame(clock.getElapsedTime());
      };
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onPointerMove);
      resizeObs.disconnect();
      visObs.disconnect();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [scrollProgressRef]);

  if (webglFailed) {
    return (
      <div
        className={`flex items-center justify-center ${className}`}
        aria-hidden="true"
      >
        <div className="relative h-72 w-72 rounded-full bg-gradient-to-tr from-magida-red/30 via-magida-orange/25 to-transparent blur-2xl" />
      </div>
    );
  }

  return <div ref={hostRef} className={className} aria-hidden="true" />;
}
