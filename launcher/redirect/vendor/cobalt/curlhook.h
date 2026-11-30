#pragma once

// Derived from Cobalt's curlhook.h (BSD-3-Clause, Copyright (c) 2023 Milxnor).
// Changes: runtime host/port overrides, diagnostic logging, and no iostream
// console dependency. See ../NOTICE.md.

#include <Windows.h>
#include <string>
#include <string_view>
#include <cstdlib>

#include "memcury.h"
#include "redirect-log.h"
#include "settings.h"
#include "url.h"
#include "vendor/cURL/curl.h"

inline CURLcode (*CurlSetOpt)(struct Curl_easy*, CURLoption, va_list) = nullptr;
inline CURLcode (*CurlEasySetOpt)(struct Curl_easy*, CURLoption, ...) = nullptr;

inline std::string RedirectValue(const char* name, const char* fallback)
{
	const char* value = std::getenv(name);
	if (value && *value) return std::string(value);
	return std::string(fallback);
}

inline std::string RedirectHost() { return RedirectValue("OGFN_REDIRECT_HOST", URL_HOST); }
inline std::string RedirectPort() { return RedirectValue("OGFN_REDIRECT_PORT", URL_PORT); }

inline std::string RedactedPath(std::string_view path)
{
	std::string value(path);
	const size_t token = value.find("eg1~");
	if (token != std::string::npos) value = value.substr(0, token) + "eg1~<redacted>";
	return value;
}

inline CURLcode CurlSetOpt_(struct Curl_easy* data, int option, ...)
{
	if (!CurlSetOpt) return CURLE_FAILED_INIT;

	va_list arg;
	va_start(arg, option);
	const auto result = CurlSetOpt(data, static_cast<CURLoption>(option), arg);
	va_end(arg);
	return result;
}

inline CURLcode CurlEasySetOptDetour(struct Curl_easy* data, int tagValue, ...)
{
	const CURLoption tag = static_cast<CURLoption>(tagValue);
	va_list arg;
	va_start(arg, tagValue);

	CURLcode result = {};

	if (!data)
	{
		va_end(arg);
		return CURLE_BAD_FUNCTION_ARGUMENT;
	}

	// The client verifies Epic's certificate chain. Pointing it at a plain
	// HTTP loopback endpoint is what makes the local backend reachable, and
	// disabling verification keeps unrelated HTTPS calls from failing.
	if (tag == CURLOPT_SSL_VERIFYPEER)
	{
		result = CurlSetOpt_(data, tag, 0);
	}
	else if (tag == CURLOPT_URL)
	{
		const char* raw = va_arg(arg, const char*);
		std::string url = raw ? raw : "";
		Uri uri = Uri::Parse(url);

		if (uri.Host.ends_with("ol.epicgames.com")
			|| uri.Host.ends_with("epicgames.dev")
			|| uri.Host.ends_with("ol.epicgames.net")
			|| uri.Host.ends_with(".akamaized.net")
			|| uri.Host.ends_with("on.epicgames.com")
			|| uri.Host.ends_with("game-social.epicgames.com")
			|| uri.Host.find("superawesome.com") != std::string_view::npos
			|| uri.Host.find("ak.epicgames.com") != std::string_view::npos)
		{
			if (CobaltUsage == ECobaltUsage::Private)
			{
				url = Uri::CreateUri(URL_PROTOCOL, RedirectHost(), RedirectPort(), uri.Path, uri.QueryString);
				// Never log query strings or bearer tokens; they can contain credentials.
				RedirectLog(
					"rewrite " + std::string(uri.Host) + RedactedPath(uri.Path) + " -> http://" +
					RedirectHost() + ":" + RedirectPort() + RedactedPath(uri.Path));
			}
			else if (CobaltUsage == ECobaltUsage::Hybrid)
			{
				if (uri.Path.find("/fortnite/api/v2/versioncheck/") != std::string_view::npos
					|| uri.Path.find("/fortnite/api/game/v2/profile") != std::string_view::npos
					|| uri.Path.find("/content/api/pages/fortnite-game") != std::string_view::npos
					|| uri.Path.find("/affiliate/api/public/affiliates/slug") != std::string_view::npos
					|| uri.Path.find("/socialban/api/public/v1") != std::string_view::npos
					|| uri.Path.find("/fortnite/api/cloudstorage/system") != std::string_view::npos)
				{
					url = Uri::CreateUri(URL_PROTOCOL, RedirectHost(), RedirectPort(), uri.Path, uri.QueryString);
					RedirectLog(
						"rewrite(hybrid) " + std::string(uri.Host) + RedactedPath(uri.Path) + " -> http://" +
						RedirectHost() + ":" + RedirectPort() + RedactedPath(uri.Path));
				}
			}
		}

		result = CurlSetOpt_(data, tag, url.c_str());
	}
	else
	{
		result = CurlSetOpt ? CurlSetOpt(data, tag, arg) : CURLE_FAILED_INIT;
	}

	va_end(arg);
	return result;
}

inline uintptr_t sigscan(const std::string& signature)
{
	return Memcury::Scanner::FindPattern(signature.c_str()).Get();
}
