// Extend Expo's default Metro config to include ../shared/ in the watched
// module tree so the client can import { app } from '../shared/schema'.
const { getDefaultConfig } = require('expo/metro-config')
const path = require('node:path')

const config = getDefaultConfig(__dirname)

const workspaceRoot = path.resolve(__dirname, '..')
config.watchFolders = [workspaceRoot]
config.resolver.nodeModulesPaths = [
	path.resolve(__dirname, 'node_modules'),
	path.resolve(workspaceRoot, 'node_modules'),
]
config.resolver.disableHierarchicalLookup = false

module.exports = config
