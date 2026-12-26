const path = require('node:path');
const fs = require('node:fs');
const { getDefaultConfig } = require('expo/metro-config');

const mobileRoot = path.resolve(__dirname, '../..');
const config = getDefaultConfig(__dirname);
const dependencies = fs.realpathSync(path.join(mobileRoot, 'node_modules'));
config.watchFolders = [path.resolve(mobileRoot, '../..'), dependencies];
config.resolver.nodeModulesPaths = [dependencies];
// A developer checkout can have a second React in the extension tree.
config.resolver.resolveRequest = require('../../metro.config').resolver.resolveRequest;
module.exports = config;
