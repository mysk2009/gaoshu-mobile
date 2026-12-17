function browserStorage(kind) {
  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage
  } catch {
    return null
  }
}

function createSafeStorage(kind) {
  const memory = new Map()
  const target = () => browserStorage(kind)

  return {
    getItem(key) {
      const name = String(key)
      if (memory.has(name)) return memory.get(name)
      try {
        return target()?.getItem(name) ?? null
      } catch {
        return null
      }
    },

    setItem(key, value) {
      const name = String(key)
      const text = String(value)
      memory.set(name, text)
      try {
        target()?.setItem(name, text)
      } catch {
        // The current page keeps using the value for this session.
      }
    },

    removeItem(key) {
      const name = String(key)
      memory.delete(name)
      try {
        target()?.removeItem(name)
      } catch {
        // A denied storage area behaves as an empty in-memory area.
      }
    },
  }
}

export const safeLocalStorage = createSafeStorage('local')
export const safeSessionStorage = createSafeStorage('session')
