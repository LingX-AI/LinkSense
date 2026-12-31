import type { Transition, Variants } from 'motion/react'

/** Shared Motion timings for the desktop renderer. Keep transitions short and ease-out. */
export const motionEase = [0.22, 1, 0.36, 1] as const

export const motionTransition = {
  fast: { duration: 0.12, ease: motionEase },
  base: { duration: 0.16, ease: motionEase },
  slow: { duration: 0.2, ease: motionEase },
  spring: { type: 'spring', visualDuration: 0.22, bounce: 0.08 },
} satisfies Record<string, Transition>

/** Newly sent user message: a short rise from the live edge, never a height animation. */
export const messageEnterVariants: Variants = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0, transition: motionTransition.base },
}

/** Small floating controls such as jump-to-latest. */
export const floatingControlVariants: Variants = {
  initial: { opacity: 0, y: 6, scale: 0.96 },
  animate: { opacity: 1, y: 0, scale: 1, transition: motionTransition.fast },
  exit: { opacity: 0, y: 4, scale: 0.97, transition: motionTransition.fast },
}

/** Decision cards appear in place; they must be actionable immediately. */
export const cardEnterVariants: Variants = {
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0, transition: motionTransition.fast },
}
