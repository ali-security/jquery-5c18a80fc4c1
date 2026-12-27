/*
 * Headless-Chrome runner for the jQuery QUnit suite (test/index.html).
 *
 * Upstream ran this suite in real browsers via TestSwarm, which prints nothing
 * to a CI log. This runner loads the same page in headless Chrome, waits for
 * QUnit to finish, and prints per-test results, a per-module table, every
 * failed assertion and a final summary. Exits non-zero on any failure or when
 * no test ran.
 *
 * Usage: NODE_PATH=<dir with puppeteer-core> node test/seal-browser-runner.js <url>
 */
"use strict";

var puppeteer = require( "puppeteer-core" );
var execSync = require( "child_process" ).execSync;

var url = process.argv[ 2 ] || "http://127.0.0.1:8000/test/index.html";
var TIMEOUT_MS = 40 * 60 * 1000;

// Tests guarded out with a /chrome/ user-agent check in the test sources.
var SKIPPED = [
	"ajax :: #14379 - jQuery.ajax() on unload -- Chrome 80+ forbids synchronous XHR during unload",
	"offset :: fractions (see #7730 and #7885) -- Chrome LayoutNG snaps offsets to 1/64px (999.984375 != 1000)"
];

function findChrome() {
	if ( process.env.CHROME_BIN ) {
		return process.env.CHROME_BIN;
	}
	var names = [ "google-chrome-stable", "google-chrome", "chromium-browser", "chromium" ];
	for ( var i = 0; i < names.length; i++ ) {
		try {
			var p = execSync( "command -v " + names[ i ], { encoding: "utf8" } ).trim();
			if ( p ) {
				return p;
			}
		} catch ( e ) {}
	}
	throw new Error( "No Chrome binary found" );
}

function sleep( ms ) {
	return new Promise( function( r ) { setTimeout( r, ms ); } );
}

async function main() {
	var chrome = findChrome();
	console.log( "Using browser: " + chrome );
	var browser = await puppeteer.launch( {
		executablePath: chrome,
		headless: "new",
		args: [ "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage" ]
	} );
	console.log( "Browser version: " + ( await browser.version() ) );
	var page = await browser.newPage();
	await page.setViewport( { width: 1280, height: 1024 } );
	page.on( "dialog", function( d ) { d.dismiss(); } );
	page.on( "pageerror", function( e ) { console.log( "[pageerror] " + e.message ); } );

	console.log( "Loading " + url );
	await page.goto( url, { waitUntil: "load", timeout: 120000 } );

	var start = Date.now();
	var lastPrint = 0;
	while ( true ) {
		var state = await page.evaluate( function() {
			var res = document.getElementById( "qunit-testresult" );
			var tests = document.querySelectorAll( "#qunit-tests > li" );
			var failed = document.querySelectorAll( "#qunit-tests > li.fail" );
			return {
				done: !!( res && res.querySelector( ".total" ) ),
				count: tests.length,
				failed: failed.length,
				text: res ? res.textContent : ""
			};
		} );
		if ( state.done ) {
			break;
		}
		if ( Date.now() - start > TIMEOUT_MS ) {
			console.log( "TIMEOUT waiting for QUnit to finish: " + state.text );
			await browser.close();
			process.exit( 2 );
		}
		if ( Date.now() - lastPrint > 30000 ) {
			lastPrint = Date.now();
			console.log( "[progress] tests started: " + state.count +
				", failed so far: " + state.failed + " | " + state.text.slice( 0, 160 ) );
		}
		await sleep( 2000 );
	}

	var results = await page.evaluate( function() {
		var out = [];
		var lis = document.querySelectorAll( "#qunit-tests > li" );
		for ( var i = 0; i < lis.length; i++ ) {
			var li = lis[ i ];
			var mod = li.querySelector( ".module-name" );
			var name = li.querySelector( ".test-name" );
			var failedEl = li.querySelector( ".counts .failed" );
			var passedEl = li.querySelector( ".counts .passed" );
			var msgs = [];
			var fails = li.querySelectorAll( "ol > li.fail" );
			for ( var j = 0; j < fails.length; j++ ) {
				msgs.push( fails[ j ].textContent.replace( /\s+/g, " " ).slice( 0, 300 ) );
			}
			out.push( {
				module: mod ? mod.textContent : "",
				name: name ? name.textContent : "",
				status: /\bfail\b/.test( li.className ) ? "FAIL" : "PASS",
				passed: passedEl ? +passedEl.textContent : 0,
				failed: failedEl ? +failedEl.textContent : 0,
				msgs: msgs
			} );
		}
		var res = document.getElementById( "qunit-testresult" );
		return {
			tests: out,
			total: +res.querySelector( ".total" ).textContent,
			passed: +res.querySelector( ".passed" ).textContent,
			failed: +res.querySelector( ".failed" ).textContent,
			text: res.textContent
		};
	} );
	await browser.close();

	var modules = {};
	var order = [];
	var testsPassed = 0, testsFailed = 0;
	results.tests.forEach( function( t ) {
		console.log( t.status + " " + t.module + " :: " + t.name +
			" (" + t.passed + " passed, " + t.failed + " failed)" );
		if ( !modules[ t.module ] ) {
			modules[ t.module ] = { tests: 0, failedTests: 0, assertions: 0 };
			order.push( t.module );
		}
		modules[ t.module ].tests++;
		modules[ t.module ].assertions += t.passed + t.failed;
		if ( t.status === "FAIL" ) {
			modules[ t.module ].failedTests++;
			testsFailed++;
		} else {
			testsPassed++;
		}
	} );

	console.log( "" );
	console.log( "===== Per-module results =====" );
	order.forEach( function( m ) {
		var s = modules[ m ];
		console.log( "  " + m + ": " + ( s.tests - s.failedTests ) + "/" + s.tests +
			" tests passed, " + s.assertions + " assertions" );
	} );

	var failedTests = results.tests.filter( function( t ) { return t.status === "FAIL"; } );
	if ( failedTests.length ) {
		console.log( "" );
		console.log( "===== Failed tests =====" );
		failedTests.forEach( function( t ) {
			console.log( "FAILED " + t.module + " :: " + t.name );
			t.msgs.forEach( function( m ) { console.log( "    - " + m ); } );
		} );
	}

	console.log( "" );
	console.log( "===== Skipped tests (excluded in source for headless Chrome) =====" );
	SKIPPED.forEach( function( s ) { console.log( "SKIPPED " + s ); } );

	console.log( "" );
	console.log( "===== QUnit summary =====" );
	console.log( results.text.replace( /\s+/g, " " ) );
	console.log( "Tests: " + results.tests.length + " total, " + testsPassed + " passed, " +
		testsFailed + " failed, " + SKIPPED.length + " skipped" );
	console.log( "Assertions: " + results.total + " total, " + results.passed + " passed, " +
		results.failed + " failed" );

	if ( results.tests.length === 0 || testsFailed > 0 || results.failed > 0 ) {
		process.exit( 1 );
	}
}

main().catch( function( e ) {
	console.error( e && e.stack || e );
	process.exit( 3 );
} );
