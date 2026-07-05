const { withAppDelegate } = require('expo/config-plugins')

/**
 * Expo config plugin that overrides `newArchEnabled()` in ReactNativeDelegate
 * to return `false`, effectively disabling bridgeless (New Architecture) mode.
 *
 * The method is injected right after the opening brace of the ReactNativeDelegate class.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
const withBridgelessDisabled = (config) => {
	return withAppDelegate(config, (mod) => {
		const contents = mod.modResults.contents

		const bridgelessMethod = `
  override func bridgelessEnabled() -> Bool {
    return false
  }
`

		// Avoid duplicate injection
		if (contents.includes('bridgelessEnabled')) {
			return mod
		}

		// Find the ReactNativeDelegate class opening brace and inject right after it
		const classDeclarationRegex
			= /(@objc\(ReactNativeDelegate\)\s*)?class ReactNativeDelegate\s*:[^{]+\{/
		const match = classDeclarationRegex.exec(contents)

		if (!match) {
			throw new Error(
				'[with-bridgeless-disabled] Could not find ReactNativeDelegate class declaration in AppDelegate.swift',
			)
		}

		const insertionIndex = match.index + match[0].length
		mod.modResults.contents
			= contents.slice(0, insertionIndex)
      + bridgelessMethod
      + contents.slice(insertionIndex)

		return mod
	})
}

module.exports = withBridgelessDisabled
