import type { NextConfig } from 'next';
import { withTruecanvas } from 'truecanvas/next';

const nextConfig: NextConfig = {
  // Required when @gravity-ui/aikit (pulls @diplodoc/transform Node fs) and
  // @gravity-ui/navigation (pulls uikit/legacy List -> optional peer react-window/auto-sizer)
  // are listed in truecanvas.config.json#libraries
  turbopack: {
    resolveAlias: {
      fs: { browser: './empty-module.js' },
      'react-virtualized-auto-sizer': './empty-module.js',
      'react-window': './empty-module.js',
    },
  },
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve = config.resolve || {};
      config.resolve.fallback = { ...config.resolve.fallback, fs: false };
    }
    return config;
  },
};

export default withTruecanvas(nextConfig);
