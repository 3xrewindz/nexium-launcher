#pragma once

// Build-time defaults. The launcher overrides these at runtime through
// OGFN_REDIRECT_HOST / OGFN_REDIRECT_PORT so the local backend port stays
// configurable without rebuilding the DLL.
enum class ECobaltUsage
{
	Private,
	Hybrid,
};

#define URL_PROTOCOL "http"
#define URL_HOST "127.0.0.1"
#define URL_PORT "5555"

constexpr static ECobaltUsage CobaltUsage = ECobaltUsage::Private;
constexpr bool bIsS13Epic = false;
