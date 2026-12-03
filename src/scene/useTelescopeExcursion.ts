import gsap from 'gsap'
import { useEffect, useRef } from 'react'
import { Quaternion, Vector3, type PerspectiveCamera } from 'three'
import {
  TELESCOPE_APPROACH_HFOV,
  TELESCOPE_APPROACH_S,
  TELESCOPE_EYEPIECE_BACK,
  TELESCOPE_FOV_PAD,
  TELESCOPE_ZOOM_S,
} from '@/config/telescope'
import { verticalFov, type StopTransform } from '@/lib/stops'
import { useInteraction } from '@/state/interaction'

/** Anime l'excursion hors tour et signale quand le retour possède encore la caméra. */
export function useTelescopeExcursion(
  camera: PerspectiveCamera,
  moon: StopTransform | null,
  pose: StopTransform,
  stopTourMove: () => void,
) {
  const excursion = useRef<gsap.core.Tween | null>(null)
  const returning = useRef(false)
  const fromPos = useRef(new Vector3())
  const fromQuat = useRef(new Quaternion())

  useEffect(() => {
    if (!moon) return

    return useInteraction.subscribe((state, prev) => {
      if (state.phase === 'telescope' && prev.phase !== 'telescope') {
        stopTourMove()
        excursion.current?.kill()
        fromPos.current.copy(camera.position)
        fromQuat.current.copy(camera.quaternion)
        const fromFov = camera.fov

        // L'OCULAIRE : la pose de la lune, reculée le long de son axe de visée.
        // Blender a déjà posé cette caméra à 58 cm du télescope, il n'y a donc
        // rien à ajouter à la scène — seulement à reculer.
        const eyePos = new Vector3(0, 0, 1)
          .applyQuaternion(moon.quaternion)
          .multiplyScalar(TELESCOPE_EYEPIECE_BACK)
          .add(moon.position)
        const eyeFov = verticalFov(TELESCOPE_APPROACH_HFOV, camera.aspect)
        const zoomFov = verticalFov(moon.hfov * TELESCOPE_FOV_PAD, camera.aspect)

        // DEUX TEMPS. En un seul vol, la caméra traversait l'instrument pour
        // finir en gros plan de lune, sans que rien ne dise qu'un télescope se
        // trouvait entre les deux. Ici on vient d'abord coller l'œil à
        // l'oculaire — c'est là que la visée s'ouvre — puis le second temps ne
        // fait plus que grossir, À L'INTÉRIEUR de la visée.
        const t = { v: 0 }
        excursion.current = gsap.to(t, {
          v: 1,
          duration: TELESCOPE_APPROACH_S,
          ease: 'power2.inOut',
          onUpdate: () => {
            camera.position.lerpVectors(fromPos.current, eyePos, t.v)
            camera.quaternion.copy(fromQuat.current).slerp(moon.quaternion, t.v)
            camera.fov = fromFov + (eyeFov - fromFov) * t.v
            camera.updateProjectionMatrix()
          },
          onComplete: () => {
            // La visée s'ouvre ICI : on est derrière l'oculaire, et le
            // grossissement qui suit se produit dans le cache circulaire.
            useInteraction.getState().settleTelescope()
            const z = { v: 0 }
            excursion.current = gsap.to(z, {
              v: 1,
              duration: TELESCOPE_ZOOM_S,
              ease: 'power2.inOut',
              onUpdate: () => {
                camera.position.lerpVectors(eyePos, moon.position, z.v)
                camera.fov = eyeFov + (zoomFov - eyeFov) * z.v
                camera.updateProjectionMatrix()
              },
              // La lune est ARRIVÉE. C'est ce moment-là que l'encadré attend,
              // et pas l'ouverture de la visée : entre les deux, on regarde un
              // ciel lointain, et une phrase sur la lune y désignerait un
              // sujet qu'on ne voit pas encore.
              onComplete: () => useInteraction.getState().revealMoon(),
            })
          },
        })
      }

      if (prev.phase === 'telescope' && state.phase !== 'telescope') {
        excursion.current?.kill()
        returning.current = true
        const backPos = camera.position.clone()
        const backQuat = camera.quaternion.clone()
        const backFov = camera.fov
        // Là où le tour pointe : c'est la pose, directement. Il fallait une
        // caméra jetable tant que la pose du tour n'existait que comme une
        // progression sur la polyligne — et cette caméra devait porter le VRAI
        // rapport d'écran, sans quoi le champ vertical était calculé pour un
        // cadre carré et le retour arrivait zoomé. Le piège disparaît avec
        // elle : `applyPose` est le seul endroit qui convertit, et il lit le
        // rapport de la caméra de rendu.
        const railFov = verticalFov(pose.hfov, camera.aspect)
        const t = { v: 0 }
        excursion.current = gsap.to(t, {
          v: 1,
          duration: 1.2,
          ease: 'power2.inOut',
          onUpdate: () => {
            camera.position.lerpVectors(backPos, pose.position, t.v)
            camera.quaternion.copy(backQuat).slerp(pose.quaternion, t.v)
            camera.fov = backFov + (railFov - backFov) * t.v
            camera.updateProjectionMatrix()
          },
          onComplete: () => {
            returning.current = false
            // La lune redevient stylisée ICI, et pas à la touche `Échap` : à
            // l'instant de la sortie elle remplit encore l'écran, et l'échange
            // s'y verrait autant qu'au clic. À la fin du retour, elle est
            // redevenue un petit disque dans la fenêtre.
            useInteraction.getState().showDetailedMoon(false)
          },
        })
      }
    })
  }, [camera, moon, pose, stopTourMove])

  return returning
}
