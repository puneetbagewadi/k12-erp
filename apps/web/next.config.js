/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@k12-erp/contracts', '@k12-erp/design-tokens'],
  reactStrictMode: true,
};

module.exports = nextConfig;
