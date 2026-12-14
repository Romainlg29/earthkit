import { useState } from 'react'
import * as THREE from 'three'

export class Mesh {
  onBeforeRender() {
    return new THREE.Vector3()
  }
}

export const Holder = () => useState(new Map())

const Root = () => null
Object.assign(Root, { List: 1 })

export const fill = (table: Record<string, number>, key: string) => {
  table[key] = 1
}

// knip would flag this
// and this
// and this
// and this
const prose = 1

// ../../shared/file.ts holds the copy
const path = 2
